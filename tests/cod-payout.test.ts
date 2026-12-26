// COD payout upload and the unpaid list, through the real routes: every group,
// saving, repeated and simultaneous uploads, undo, access, limits and the CSV.
// Fake orders and fake files only.
import * as XLSX from "xlsx"
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"
import mongoose from "mongoose"
import { NextRequest } from "next/server"
import { Order } from "@/lib/models/order"
import { User } from "@/lib/models/user"
import { CodPayoutUpload } from "@/lib/models/cod-payout-upload"
import { connectTestDb, disconnectTestDb } from "./setup-db"
import { payoutFile, payoutRow, type Cells, type FileType } from "./fixtures/payout-file"

vi.mock("next-auth", () => ({ default: vi.fn(() => vi.fn()), getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }))
vi.mock("@/lib/whatsapp-order", () => ({ sendOrderConfirmationWhatsApp: vi.fn() }))

import { getServerSession } from "next-auth"
import { sendEmail } from "@/lib/email"
import { sendOrderConfirmationWhatsApp } from "@/lib/whatsapp-order"
import { newCodTracking } from "@/lib/cod-status"
import { undoCodReceived } from "@/lib/cod-tracking"
import { addDays, indiaDay, indiaDayStart } from "@/lib/india-time"
import { MAX_PAYOUT_FILE_BYTES, type PayoutPreview, type PayoutSaved } from "@/lib/cod-payout-groups"
import { GET as uploadsGET, POST as payoutPOST } from "@/app/api/admin/orders/cod-payout/route"
import { POST as undoPOST } from "@/app/api/admin/orders/cod-payout/undo/route"
import { GET as unpaidGET } from "@/app/api/admin/orders/cod-unpaid/route"
import { POST as codPOST } from "@/app/api/admin/orders/cod-status/route"
import { GET as customerGET } from "@/app/api/orders/[id]/route"

const ADMIN = "admin@nezal.test"
const ADMIN2 = "second@nezal.test"
const signIn = (email: string | null) => vi.mocked(getServerSession).mockResolvedValue(email ? ({ user: { email } } as any) : null)
const TODAY = indiaDay(new Date())
const PAID = addDays(TODAY, -2)
const placed = (daysAgo: number) => new Date(indiaDayStart(addDays(TODAY, -daysAgo)).getTime() + 3_600_000)

beforeAll(async () => {
  await connectTestDb()
  await Order.init()
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no outside calls in tests") }))
})
afterAll(async () => {
  vi.unstubAllGlobals()
  await disconnectTestDb()
})
beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), User.deleteMany({}), CodPayoutUpload.deleteMany({})])
  await User.create([
    { email: ADMIN, name: "Admin", role: "admin" },
    { email: ADMIN2, name: "Second", role: "admin" },
    { email: "buyer@nezal.test", name: "Buyer", role: "user" },
  ])
  signIn(ADMIN)
})

let seq = 0
const collected = () => ({ ...newCodTracking(), status: "collected", collectedAt: placed(8) })
const make = async (fields: Record<string, unknown> = {}): Promise<any> => {
  seq += 1
  return Order.create({
    orderNumber: `ORD-FAKE-${seq}`, items: [], totalAmount: 100, paymentMethod: "cod", paymentStatus: "pending",
    orderStatus: "delivered", shippingStatus: "delivered", guestEmail: "buyer@nezal.test", guestName: "Fake Buyer", guestPhone: "9000000000",
    shippingAddress: { name: "Fake Buyer", phone: "9000000000", address: "1 Fake Street", city: "Pune" },
    awbCode: `141124${String(seq).padStart(8, "0")}`, courierName: "Fake Courier", createdAt: placed(12), codTracking: collected(), ...fields,
  } as any)
}
const rowFor = (order: any, cells: Cells = {}) =>
  payoutRow({ "Order Id": String(order._id), AWB: order.awbCode ?? "", "Order Value": order.totalAmount, "Remittance Date": PAID, "Delivered Date": addDays(TODAY, -8), "Shipped Date": addDays(TODAY, -11), ...cells })
const reload = (order: any) => Order.findById(order._id).lean<any>()

const send = async (file: Buffer | null, fields: Record<string, string>) => {
  const form = new FormData()
  if (file) form.set("file", new File([new Uint8Array(file)], "payout.xls"))
  for (const [name, value] of Object.entries(fields)) form.set(name, value)
  const res = await payoutPOST(new NextRequest("http://localhost/api/admin/orders/cod-payout", { method: "POST", body: form }))
  return { status: res.status, data: await res.json() }
}
const preview = async (file: Buffer): Promise<PayoutPreview> => {
  const { status, data } = await send(file, { action: "preview" })
  expect(status, data.error).toBe(200)
  return data
}
type Choice = { id: string; note?: string }
const readyIn = (p: PayoutPreview): Choice[] => p.rows.filter((r) => r.group === "ready").map((r) => ({ id: r.orderId }))
const save = async (file: Buffer, p: PayoutPreview, choices: Choice[]): Promise<PayoutSaved> => {
  const { status, data } = await send(file, { action: "save", fileHash: p.fileHash, choices: JSON.stringify(choices) })
  expect(status, data.error).toBe(200)
  return data
}
const upload = async (rows: Cells[], type?: FileType) => {
  const file = payoutFile(rows, { type })
  const p = await preview(file)
  return { file, preview: p, result: await save(file, p, readyIn(p)) }
}
const undo = async (uploadId: unknown) => {
  const res = await undoPOST(new NextRequest("http://localhost/api/admin/orders/cod-payout/undo", { method: "POST", body: JSON.stringify({ uploadId }) }))
  return { status: res.status, data: await res.json() }
}
const unpaid = (query = "") => unpaidGET(new NextRequest(`http://localhost/api/admin/orders/cod-unpaid${query}`))
/** Every document, to prove that nothing changed */
const dump = async () => JSON.stringify([await Order.find().sort({ _id: 1 }).lean(), await CodPayoutUpload.find().sort({ _id: 1 }).lean()])
/** An order without what this feature may change */
const rest = (order: any) => {
  const { codTracking, updatedAt, ...others } = order
  return JSON.stringify(others)
}

describe("the preview", () => {
  it("puts each row in its group, adds them up per group and per payout, and saves nothing", async () => {
    const online = { paymentMethod: "ccavenue", paymentStatus: "completed", codTracking: undefined }
    const o = {
      collected: await make(),
      toCollect: await make({ codTracking: newCodTracking(), orderStatus: "shipped", shippingStatus: "shipped" }),
      notSet: await make({ codTracking: undefined }),
      oneRupee: await make({ totalAmount: 250.5 }),
      returnedLater: await make({ orderStatus: "cancelled", shippingStatus: "cancelled" }),
      checkout: await make({ paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "cod" }),
      less: await make({ totalAmount: 300 }),
      more: await make({ totalAmount: 100 }),
      received: await make({ codTracking: { ...collected(), status: "received", receivedOn: indiaDayStart(PAID), reference: "OLDUTR" } }),
      returned: await make({ codTracking: { ...newCodTracking(), status: "returned" }, shippingStatus: "rto_delivered" }),
      cancelledNotSet: await make({ codTracking: undefined, orderStatus: "cancelled" }),
      onItsWayBack: await make({ codTracking: newCodTracking(), shippingStatus: "rto_initiated" }),
      cameBack: await make({ shippingStatus: "rto_delivered" }),
      online: await make(online),
      checkoutPrepaid: await make({ ...online, paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "prepaid" }),
      twice: await make(),
      adjusted: await make(),
      adjustedAndDiffers: await make(),
      badAdjustment: await make(),
    }
    const missing = String(new mongoose.Types.ObjectId())
    const rows = [
      rowFor(o.collected), rowFor(o.toCollect), rowFor(o.notSet), rowFor(o.oneRupee, { "Order Value": 249.5 }),
      rowFor(o.returnedLater, { "CRF ID": "9000002", UTR: "FAKEUTR0002" }), rowFor(o.checkout, { "CRF ID": "9000002", UTR: "FAKEUTR0002", "Order Id": String(o.checkout._id).toUpperCase() }),
      rowFor(o.less, { "Order Value": 298.99 }), rowFor(o.more, { "Order Value": 101.01 }),
      rowFor(o.received), rowFor(o.returned), rowFor(o.cancelledNotSet), rowFor(o.onItsWayBack), rowFor(o.cameBack),
      rowFor(o.online), rowFor(o.checkoutPrepaid),
      rowFor(o.twice), rowFor(o.twice, { "CRF ID": "9000002" }),
      rowFor(o.adjusted, { total_adjusted_amt: 25.5, "Linked CRF Ids": "9000009" }), rowFor(o.adjustedAndDiffers, { "Order Value": 50, total_adjusted_amt: "-50" }), rowFor(o.badAdjustment, { total_adjusted_amt: "see note" }),
      ...[[missing, 70], ["", 80], ["#1234", 90]].map(([id, value]) => payoutRow({ "Order Id": id, "Order Value": value, "Remittance Date": PAID })),
    ]
    const before = await dump()
    for (const type of ["xls", "xlsx", "csv"] as const) {
      const p = await preview(payoutFile(rows, { type }))
      const groupOf = (order: any) => p.rows.filter((r) => r.orderId === String(order._id)).map((r) => r.group)
      for (const order of [o.collected, o.toCollect, o.notSet, o.oneRupee, o.returnedLater, o.checkout]) expect(groupOf(order)).toEqual(["ready"])
      for (const order of [o.less, o.more]) expect(groupOf(order)).toEqual(["amount_differs"])
      expect(groupOf(o.received)).toEqual(["received"])
      for (const order of [o.returned, o.cancelledNotSet, o.onItsWayBack, o.cameBack]) expect(groupOf(order)).toEqual(["returned"])
      for (const order of [o.online, o.checkoutPrepaid]) expect(groupOf(order)).toEqual(["not_cod"])
      expect(groupOf(o.twice)).toEqual(["repeated", "repeated"])
      for (const order of [o.adjusted, o.adjustedAndDiffers, o.badAdjustment]) expect(groupOf(order)).toEqual(["adjustment"])

      expect(p.groups).toEqual({
        ready: { count: 6, amount: 749.5 },
        amount_differs: { count: 2, amount: 400 },
        received: { count: 1, amount: 100 },
        returned: { count: 4, amount: 400 },
        adjustment: { count: 3, amount: 250 },
        repeated: { count: 2, amount: 200 },
        not_cod: { count: 2, amount: 200 },
        not_found: { count: 3, amount: 240 },
        check: { count: 0, amount: 0 },
      })
      expect(p.total).toEqual({ count: 23, amount: 2539.5 })
      expect(p.payouts.map((x) => [x.crfId, x.count, x.amount, x.days, x.utrs])).toEqual([
        ["9000001", 20, 2239.5, [PAID], ["FAKEUTR0001"]],
        ["9000002", 3, 300, [PAID], ["FAKEUTR0002", "FAKEUTR0001"]],
      ])
      expect(p.payouts[1].groups).toEqual({ ready: { count: 2, amount: 200 }, repeated: { count: 1, amount: 100 } })
      const reason = (order: any) => p.rows.find((r) => r.orderId === String(order._id))!.reason
      expect(reason(o.less)).toBe("Rs 1.01 less than the order total")
      const paidText = indiaDayStart(PAID).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })
      expect(reason(o.received)).toBe(`Received on ${paidText}, reference OLDUTR`)
      expect([o.returned, o.cancelledNotSet, o.onItsWayBack, o.cameBack].map(reason)).toEqual([
        "The parcel came back", "The order was cancelled", "The parcel is on its way back", "The parcel came back",
      ])
      expect(reason(o.twice)).toBe("Also in row 18")
    }
    expect(await dump()).toBe(before)
  })

  it("holds back rows that can't be saved properly or have another AWB", async () => {
    const cases: [Cells, string | null][] = [
      [{ UTR: "" }, "No UTR"],
      [{ UTR: "1.41E+17" }, "UTR is not complete"],
      [{ "CRF ID": "" }, "No CRF ID"],
      [{ "CRF ID": "1.2E+15" }, "CRF ID is not complete"],
      [{ "Remittance Date": "" }, "Remittance Date is missing"],
      [{ "Remittance Date": addDays(TODAY, 1) }, "in the future"],
      [{ "Remittance Date": addDays(TODAY, -13) }, "before the order was placed"],
      [{ "Order Value": "abc" }, "Order Value can't be read"],
      [{ "Order Value": 0 }, "Order Value can't be read"],
      [{ AWB: "99999999999999" }, "another AWB"],
      [{ AWB: "1.41124E+13" }, null],
      [{ AWB: "" }, null],
      [{ "Remittance Date": addDays(TODAY, -12) }, null],
      [{ "Remittance Date": TODAY }, null],
    ]
    const rows: Cells[] = []
    for (const [cells] of cases) rows.push(rowFor(await make(), cells))
    const p = await preview(payoutFile(rows))
    cases.forEach(([cells, reason], i) => {
      const label = JSON.stringify(cells)
      expect(p.rows[i].group, label).toBe(reason ? "check" : "ready")
      if (reason) expect(p.rows[i].reason, label).toContain(reason)
    })
    expect((await preview(payoutFile([rowFor(await make({ awbCode: null }), { AWB: "123" })]))).rows[0].group).toBe("ready")
  })

  it.each(["xls", "xlsx", "csv"] as const)("matches an AWB that Excel stored as a number with the text on the order (%s)", async (type) => {
    const order = await make({ awbCode: "14112362985420" })
    const other = await make({ awbCode: "14112362985421" })
    const file = payoutFile([rowFor(order, { AWB: 14112362985420 }), rowFor(other, { AWB: 14112362985420 })], { type })
    // Really a number in the Excel file, not text
    if (type !== "csv") expect(XLSX.read(file).Sheets["AWB level report"].B2).toMatchObject({ t: "n", v: 14112362985420 })
    const { rows, groups } = await preview(file)
    expect(rows[0]).toMatchObject({ group: "ready", reason: null })
    // A CSV only has what Excel showed (1.41124E+13), so there the last digit can't differ
    if (type !== "csv") {
      expect(rows[0].awb).toBe("14112362985420")
      expect(rows[1]).toMatchObject({ group: "check", reason: "The order has another AWB: 14112362985421" })
      expect(groups.check.count).toBe(1)
    }
  })
})

describe("saving", () => {
  it("marks the orders received with all details, and changes nothing else", async () => {
    const [a, b, c] = [await make(), await make({ codTracking: undefined, totalAmount: 200.4 }), await make()]
    const before = await Promise.all([a, b, c].map(reload))
    const { result } = await upload([rowFor(a), rowFor(b, { "Order Value": 200, "CRF ID": "9000002", UTR: "FAKEUTR0002", "Remittance Date": addDays(TODAY, -1) })])
    expect(result).toMatchObject({ saved: { count: 2, amount: 300 }, skipped: [] })

    const after = await Promise.all([a, b, c].map(reload))
    expect(after.map(rest)).toEqual(before.map(rest))
    expect(after[2]).toEqual(before[2])
    expect(after[0].codTracking).toMatchObject({
      status: "received", receivedOn: indiaDayStart(PAID), reference: "FAKEUTR0001", crfId: "9000001", receivedAmount: 100,
      receivedBy: ADMIN, receivedFrom: "collected", batch: result.uploadId, collectedAt: before[0].codTracking.collectedAt,
    })
    expect(after[1].codTracking).toMatchObject({ status: "received", receivedOn: indiaDayStart(addDays(TODAY, -1)), reference: "FAKEUTR0002", crfId: "9000002", receivedAmount: 200, receivedFrom: "not_set" })
    expect(after[1].codTracking).not.toHaveProperty("receivedNote")
    expect(after[0].codTracking.history.at(-1)).toMatchObject({ from: "collected", to: "received", by: ADMIN, reference: "FAKEUTR0001", crfId: "9000001", amount: 100 })

    const { uploads } = await (await uploadsGET()).json()
    expect(uploads).toEqual([{ id: result.uploadId, at: expect.any(String), by: ADMIN, crfIds: ["9000001", "9000002"], count: 2, amount: 300, undone: null }])
    expect(sendEmail).not.toHaveBeenCalled()
    expect(sendOrderConfirmationWhatsApp).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it("never shows any of it to the customer", async () => {
    const order = await make()
    await upload([rowFor(order)])
    signIn("buyer@nezal.test")
    const res = await customerGET(new NextRequest("http://localhost/api/orders/x"), { params: Promise.resolve({ id: String(order._id) }) })
    expect(res.status).toBe(200)
    expect(await res.text()).not.toMatch(/FAKEUTR|9000001|codTracking|admin@/)
  })

  it("takes a different amount only with a note, and never the other groups, whatever is sent", async () => {
    const differs = await make({ totalAmount: 300 })
    const never = {
      received: await make({ codTracking: { ...collected(), status: "received", batch: "x" } }),
      returned: await make({ codTracking: { ...newCodTracking(), status: "returned" } }),
      online: await make({ paymentMethod: "ccavenue", paymentStatus: "completed", codTracking: undefined }),
      twice: await make(),
      adjusted: await make(),
      check: await make(),
    }
    const outside = await make()
    const missing = String(new mongoose.Types.ObjectId())
    const file = payoutFile([
      rowFor(differs, { "Order Value": 250 }), rowFor(never.received), rowFor(never.returned), rowFor(never.online), rowFor(never.twice), rowFor(never.twice),
      rowFor(never.adjusted, { total_adjusted_amt: 1 }), rowFor(never.check, { UTR: "" }), payoutRow({ "Order Id": missing }),
    ])
    const p = await preview(file)
    const all = [...Object.values(never).map((o) => String(o._id)), String(outside._id), missing]
    const before = await dump()
    const refused = await save(file, p, [{ id: String(differs._id), note: "   " }, ...all.map((id) => ({ id, note: "Please" }))])
    expect(refused.saved.count).toBe(0)
    expect(refused.uploadId).toBeNull()
    expect(refused.skipped.map((s) => s.reason)).toEqual([
      "Amount differs: a note is needed", "Already received", "Returned or cancelled", "Not a COD order", "Repeated in the file: Also in row 6",
      "Has an adjustment: Adjusted by Rs 1.00", "Needs checking: No UTR, so it may not be paid yet", "Not in this file", "Order not found: No order with this Order Id",
    ])
    expect(await dump()).toBe(before)

    const saved = await save(file, p, [{ id: String(differs._id), note: " Rs 50 was a courier claim " }])
    expect(saved.saved).toEqual({ count: 1, amount: 250 })
    const order = await reload(differs)
    expect(order.totalAmount).toBe(300)
    expect(order.codTracking).toMatchObject({ status: "received", receivedAmount: 250, receivedNote: "Rs 50 was a courier claim" })
    expect(order.codTracking.history.at(-1).note).toBe("Rs 50 was a courier claim")
  })

  it("checks every order again: ones that changed after the preview are left alone", async () => {
    const [ok, cancelled, repriced, done, gone] = [await make(), await make({ codTracking: newCodTracking() }), await make(), await make(), await make()]
    const file = payoutFile([ok, cancelled, repriced, done, gone].map((o) => rowFor(o)))
    const p = await preview(file)
    expect(p.groups.ready.count).toBe(5)
    await Order.updateOne({ _id: cancelled._id }, { $set: { orderStatus: "cancelled", shippingStatus: "cancelled" } })
    await Order.updateOne({ _id: repriced._id }, { $set: { totalAmount: 500 } })
    await Order.deleteOne({ _id: gone._id })
    await codPOST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ action: "receive", orderIds: [String(done._id)], date: TODAY, reference: "BYHAND" }) }))
    const result = await save(file, p, readyIn(p))
    expect(result.saved.count).toBe(1)
    expect(result.skipped.map((s) => s.reason.split(":")[0])).toEqual(["Returned or cancelled", "Amount differs", "Already received", "Order not found"])
    expect((await reload(done)).codTracking.reference).toBe("BYHAND")
    expect((await reload(ok)).codTracking.status).toBe("received")
  })

  it("saves only what was selected, and only from the file that was previewed", async () => {
    const [a, b] = [await make(), await make()]
    const file = payoutFile([rowFor(a), rowFor(b)])
    const p = await preview(file)
    const other = payoutFile([rowFor(a, { UTR: "OTHER" }), rowFor(b)])
    const res = await send(other, { action: "save", fileHash: p.fileHash, choices: JSON.stringify(readyIn(p)) })
    expect(res.status).toBe(409)
    expect((await save(file, p, [{ id: String(a._id) }])).saved.count).toBe(1)
    expect((await reload(b)).codTracking.status).toBe("collected")
  })
})

describe("the same file again", () => {
  it.each(["xls", "xlsx", "csv"] as const)("changes nothing (%s)", async (type) => {
    const orders = [await make(), await make()]
    const rows = orders.map((o) => rowFor(o))
    const first = await upload(rows, type)
    const before = await dump()
    const p = await preview(first.file)
    expect(p.groups.received.count).toBe(2)
    expect(readyIn(p)).toEqual([])
    // Even if the old selection is sent again
    const again = await save(first.file, p, readyIn(first.preview))
    expect(again).toMatchObject({ uploadId: null, saved: { count: 0 } })
    expect(again.skipped).toHaveLength(2)
    expect(await dump()).toBe(before)
  })
})

describe("two admins at once", () => {
  it("marks each order once, and each upload can undo only its own", async () => {
    const orders = await Promise.all(Array.from({ length: 60 }, () => make()))
    const file = payoutFile(orders.map((o) => rowFor(o)))
    const p = await preview(file)
    vi.mocked(getServerSession)
      .mockResolvedValueOnce({ user: { email: ADMIN } } as any)
      .mockResolvedValueOnce({ user: { email: ADMIN2 } } as any)
      .mockResolvedValueOnce({ user: { email: ADMIN } } as any)
      .mockResolvedValueOnce({ user: { email: ADMIN2 } } as any)
    const results = await Promise.all(Array.from({ length: 4 }, () => save(file, p, readyIn(p))))

    expect(results.reduce((sum, r) => sum + r.saved.count, 0)).toBe(60)
    for (const r of results) expect(r.saved.count + r.skipped.length).toBe(60)
    const saved = await Order.find().lean<any[]>()
    for (const order of saved) {
      expect(order.codTracking.status).toBe("received")
      expect(order.codTracking.history.filter((h: any) => h.to === "received")).toHaveLength(1)
    }
    const uploads = await CodPayoutUpload.find().lean()
    expect(uploads.map((u) => String(u._id)).sort()).toEqual(results.filter((r) => r.saved.count).map((r) => r.uploadId).sort())
    for (const u of uploads) {
      const own = saved.filter((o) => o.codTracking.batch === String(u._id))
      expect(u.count).toBe(own.length)
      expect(u.orders.map((e: any) => String(e.order)).sort()).toEqual(own.map((o) => String(o._id)).sort())
      expect(new Set(own.map((o) => o.codTracking.receivedBy))).toEqual(new Set([u.by]))
    }
    for (const u of uploads) expect((await undo(String(u._id))).data).toEqual({ undone: u.count, skipped: [] })
    expect(await Order.countDocuments({ "codTracking.status": "collected" } as any)).toBe(60)
  })

  it("lets the upload and a change by hand meet without mixing them", async () => {
    const orders = await Promise.all(Array.from({ length: 20 }, () => make()))
    const file = payoutFile(orders.map((o) => rowFor(o)))
    const p = await preview(file)
    const [saved, byHand] = await Promise.all([
      save(file, p, readyIn(p)),
      codPOST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ action: "receive", orderIds: orders.map((o) => String(o._id)), date: TODAY, reference: "BYHAND" }) })).then((r) => r.json()),
    ])
    expect(saved.saved.count + byHand.updated.length).toBe(20)
    for (const order of await Order.find().lean<any[]>()) {
      const { batch, reference, crfId, history } = order.codTracking
      expect([reference, crfId]).toEqual(batch === saved.uploadId ? ["FAKEUTR0001", "9000001"] : ["BYHAND", undefined])
      expect(history.filter((h: any) => h.to === "received")).toHaveLength(1)
    }
  })
})

describe("undoing an upload", () => {
  it("puts every order back as it was, once, and the file can be uploaded again", async () => {
    const orders = [
      await make(), await make({ codTracking: undefined }),
      await make({ codTracking: newCodTracking(), orderStatus: "shipped", shippingStatus: "shipped" }),
      await make({ orderStatus: "cancelled", shippingStatus: "cancelled" }),
    ]
    const before = await Promise.all(orders.map(reload))
    const { file, result } = await upload(orders.map((o) => rowFor(o)))
    expect(result.saved.count).toBe(4)
    signIn(ADMIN2)
    expect(await undo(result.uploadId)).toEqual({ status: 200, data: { undone: 4, skipped: [] } })
    const after = await Promise.all(orders.map(reload))
    after.forEach((order, i) => {
      const { history, ...tracking } = order.codTracking
      const { history: earlier = [], ...was } = before[i].codTracking ?? {}
      expect(tracking).toEqual(was)
      expect(history).toHaveLength(earlier.length + 2)
      expect(history.at(-1)).toMatchObject({ from: "received", by: ADMIN2 })
      expect(rest(order)).toBe(rest(before[i]))
    })
    const { uploads } = await (await uploadsGET()).json()
    expect(uploads[0].undone).toMatchObject({ by: ADMIN2, count: 4 })

    const state = await dump()
    const again = await undo(result.uploadId)
    expect(again.data.undone).toBe(0)
    expect(again.data.skipped).toHaveLength(4)
    expect(await dump()).toBe(state)

    const p = await preview(file)
    expect((await save(file, p, readyIn(p))).saved.count).toBe(4)
  })

  it("skips orders that changed since, and says why", async () => {
    const orders = await Promise.all(Array.from({ length: 7 }, () => make()))
    const [same, shipping, total, payment, byHand, again, deleted] = orders
    const { result } = await upload(orders.map((o) => rowFor(o)))
    const hand = (action: string, order: any) =>
      codPOST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ action, orderIds: [String(order._id)], date: TODAY, reference: "BYHAND" }) }))
    await Order.updateOne({ _id: shipping._id }, { $set: { shippingStatus: "rto_delivered" } })
    await Order.updateOne({ _id: total._id }, { $set: { totalAmount: 90 } })
    await Order.updateOne({ _id: payment._id }, { $set: { paymentStatus: "completed" } })
    await hand("undo", byHand)
    await hand("undo", again)
    await hand("receive", again)
    await Order.deleteOne({ _id: deleted._id })
    // Not a change to the order itself
    await Order.updateOne({ _id: same._id }, { $set: { whatsappConfirmationSentAt: new Date() } })
    const before = await Promise.all([shipping, total, payment, byHand, again].map(reload))

    const { data } = await undo(result.uploadId)
    expect(data.undone).toBe(1)
    expect(data.skipped.map((s: any) => s.reason)).toEqual([
      "The shipping status changed since", "The order total changed since", "The payment status changed since",
      "The COD status was changed since", "The COD status was changed since", "The order was deleted",
    ])
    expect((await reload(same)).codTracking.status).toBe("collected")
    expect(await Promise.all([shipping, total, payment, byHand, again].map(reload))).toEqual(before)
  })

  it("can only take back what that upload marked", async () => {
    const [own, other] = [await make(), await make()]
    const { result } = await upload([rowFor(own)])
    await upload([rowFor(other)])
    const answer = await undoCodReceived({ orderIds: [own, other].map((o) => String(o._id)), admin: ADMIN, batch: result.uploadId! })
    expect(answer.updated).toEqual([String(own._id)])
    expect((await reload(other)).codTracking.status).toBe("received")
  })

  it("undoes an upload that was cut off halfway", async () => {
    const [a, b] = [await make(), await make()]
    const { result } = await upload([rowFor(a), rowFor(b)])
    // As if the server had stopped before b was marked
    await Order.updateOne({ _id: b._id }, { $set: { codTracking: collected() } })
    expect((await undo(result.uploadId)).data).toMatchObject({ undone: 1, skipped: [{ id: String(b._id) }] })
  })

  it("by two admins at once changes each order back once", async () => {
    const orders = await Promise.all(Array.from({ length: 30 }, () => make()))
    const { result } = await upload(orders.map((o) => rowFor(o)))
    const answers = await Promise.all([undo(result.uploadId), undo(result.uploadId), undo(result.uploadId)])
    for (const { status } of answers) expect(status).toBe(200)
    for (const order of await Order.find().lean<any[]>()) {
      expect(order.codTracking.status).toBe("collected")
      expect(order.codTracking.history.filter((h: any) => h.from === "received")).toHaveLength(1)
    }
  })

  it("answers for an upload that doesn't exist", async () => {
    expect((await undo(String(new mongoose.Types.ObjectId()))).status).toBe(404)
    for (const id of ["x", null, { $ne: null }, undefined]) expect((await undo(id)).status).toBe(400)
  })
})

describe("2,000 rows", () => {
  it("previews, saves, repeats and undoes them", async () => {
    const orders: any[] = Array.from({ length: 2000 }, (_, i) => ({
      _id: new mongoose.Types.ObjectId(), orderNumber: `ORD-BULK-${i}`, totalAmount: 100 + (i % 7) / 10, paymentMethod: "cod", paymentStatus: "pending",
      orderStatus: "delivered", shippingStatus: "delivered", awbCode: String(14112400000000 + i), createdAt: placed(12), updatedAt: placed(8), codTracking: collected(),
    }))
    await Order.collection.insertMany(orders)
    const rows = orders.map((o, i) => rowFor(o, { "CRF ID": String(9000000 + Math.floor(i / 100)), UTR: `FAKEUTR${Math.floor(i / 100)}`, AWB: Number(o.awbCode) }))
    const started = Date.now()
    const { preview: p, result, file } = await upload(rows)
    expect(p.groups.ready.count).toBe(2000)
    expect(p.payouts).toHaveLength(20)
    const total = orders.reduce((sum, o) => sum + Math.round(o.totalAmount * 100), 0) / 100
    expect(result).toMatchObject({ saved: { count: 2000, amount: total }, skipped: [] })
    expect((await preview(file)).groups.received).toEqual({ count: 2000, amount: total })
    expect((await undo(result.uploadId)).data).toEqual({ undone: 2000, skipped: [] })
    expect(await Order.countDocuments({ "codTracking.status": "collected", "codTracking.batch": null } as any)).toBe(2000)
    expect(Date.now() - started).toBeLessThan(20_000)
  })
})

describe("requests that are refused", () => {
  it("only lets admins in, and changes nothing for others", async () => {
    const order = await make()
    const { result } = await upload([rowFor(order)])
    const file = payoutFile([rowFor(await make())])
    const before = await dump()
    for (const email of [null, "buyer@nezal.test", "nobody@nezal.test"]) {
      signIn(email)
      for (const action of ["preview", "save"]) expect(await send(file, { action })).toEqual({ status: 401, data: { error: "Unauthorized" } })
      expect((await undo(result.uploadId)).status).toBe(401)
      for (const res of [await uploadsGET(), await unpaid(), await unpaid("?format=csv")]) {
        expect(res.status).toBe(401)
        expect(await res.json()).toEqual({ error: "Unauthorized" })
      }
    }
    expect(await dump()).toBe(before)
  })

  it("says what is wrong with the file or the request", async () => {
    const order = await make()
    const file = payoutFile([rowFor(order)])
    const { fileHash } = await preview(file)
    const before = await dump()
    const errorOf = async (f: Buffer | null, fields: Record<string, string>, status = 400) => {
      const res = await send(f, fields)
      expect(res.status).toBe(status)
      return res.data.error
    }
    expect(await errorOf(Buffer.from("<html>"), { action: "preview" })).toContain("can't be read")
    expect(await errorOf(payoutFile([rowFor(order)], { sheet: "Orders" }), { action: "preview" })).toContain('no "AWB level report" sheet')
    expect(await errorOf(payoutFile([rowFor(order)], { headings: ["CRF ID", "AWB", "Order Id", "Order Value"] }), { action: "preview" })).toBe("Columns missing from the file: Remittance Date, UTR, total_adjusted_amt.")
    expect(await errorOf(null, { action: "preview" })).toBe("Choose a file")
    expect(await errorOf(file, { action: "delete" })).toBe("Invalid action")
    const saveWith = (choices: string) => errorOf(file, { action: "save", fileHash, choices })
    expect(await saveWith("[]")).toBe("Choose at least one order")
    expect(await saveWith("{")).toBe("Invalid selection")
    expect(await saveWith('[{"id":{"$ne":null}}]')).toBe("Invalid order id")
    expect(await saveWith(JSON.stringify([{ id: String(order._id), note: 5 }]))).toBe("Invalid note")
    expect(await saveWith(JSON.stringify([{ id: String(order._id), note: "x".repeat(301) }]))).toContain("at most 300")
    expect(await errorOf(Buffer.alloc(MAX_PAYOUT_FILE_BYTES + 1, 65), { action: "preview" }, 413)).toContain("at most 5 MB")
    expect(await errorOf(Buffer.alloc(MAX_PAYOUT_FILE_BYTES + 2_000_000, 65), { action: "preview" }, 413)).toContain("at most 5 MB")
    const noForm = await payoutPOST(new NextRequest("http://localhost/x", { method: "POST", body: "hello" }))
    expect(noForm.status).toBe(400)
    expect(await dump()).toBe(before)
  })
})

describe("the unpaid list", () => {
  const collectedAgo = (days: number, extra: object = {}) =>
    make({ createdAt: placed(days + 5), codTracking: { ...newCodTracking(), status: "collected", collectedAt: placed(days) }, ...extra })
  const list = async (query = "") => (await unpaid(query)).json()

  it("shows orders collected more than X days ago and not received, oldest first, with the total", async () => {
    const [old, day15] = [await collectedAgo(40, { totalAmount: 250.25 }), await collectedAgo(15)]
    const [day14] = [await collectedAgo(14), await collectedAgo(3)]
    await make({ createdAt: placed(60), codTracking: newCodTracking() })
    await make({ createdAt: placed(60), codTracking: { ...collected(), status: "received", collectedAt: placed(50) } })
    await make({ createdAt: placed(60), paymentMethod: "ccavenue", paymentStatus: "completed", codTracking: undefined })
    // From the script for old orders: Collected without a date
    const noDate = await make({ createdAt: placed(90), codTracking: { status: "collected" } })
    await make({ createdAt: placed(10), codTracking: { status: "collected" } })

    const byDefault = await list()
    expect(byDefault).toMatchObject({ days: 14, count: 3, amount: 450.25 })
    expect(byDefault.orders.map((o: any) => [o.orderNumber, o.days])).toEqual([[noDate.orderNumber, null], [old.orderNumber, 40], [day15.orderNumber, 15]])
    expect((await list("?days=13")).orders.map((o: any) => o.orderNumber)).toContain(day14.orderNumber)
    expect((await list("?days=0")).count).toBe(6)
    expect(await list("?days=365")).toMatchObject({ count: 0, amount: 0, orders: [] })
    for (const days of ["-1", "366", "abc", "1.5", "", "1e2"]) expect((await unpaid(`?days=${days}`)).status, days).toBe(400)

    await upload([rowFor(old), rowFor(day15)])
    expect((await list()).count).toBe(1)
  })

  it("exports a CSV with no customer details and nothing Excel would run", async () => {
    const order = await collectedAgo(20, { courierName: '=HYPERLINK("http://x","y")', awbCode: "+123" })
    const res = await unpaid("?days=14&format=csv")
    expect(res.headers.get("content-type")).toContain("text/csv")
    expect(res.headers.get("content-disposition")).toContain(`unpaid-cod-14-days-${TODAY}.csv`)
    const csv = (await res.text()).replace("\uFEFF", "")
    expect(csv.split("\r\n")).toEqual([
      "Order number,Order Id,AWB,Courier,Placed on,Collected on,Days since collected,Amount (Rs)",
      `${order.orderNumber},${order._id},'+123,"'=HYPERLINK(""http://x"",""y"")",${addDays(TODAY, -25)},${addDays(TODAY, -20)},20,100`,
      "",
    ])
    for (const text of [csv, JSON.stringify(await list())]) expect(text).not.toMatch(/buyer|Fake Buyer|9000000000|Fake Street|Pune/i)
  })

  it("exports every order, even when the screen shows only the first 500", async () => {
    await Order.collection.insertMany(
      Array.from({ length: 620 }, (_, i) => ({ orderNumber: `ORD-UNPAID-${i}`, totalAmount: 10, paymentMethod: "cod", createdAt: placed(40), codTracking: { status: "collected", collectedAt: placed(30) } })) as any
    )
    const shown = await list()
    expect([shown.count, shown.amount, shown.orders.length]).toEqual([620, 6200, 500])
    expect((await (await unpaid("?format=csv")).text()).trim().split("\r\n")).toHaveLength(621)
  })
})

