// COD money tracking: every status change, admin updates and undo, repeated,
// late and out-of-order Shiprocket updates, returns, access, and old orders.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"
import mongoose from "mongoose"
import { NextRequest } from "next/server"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { User } from "@/lib/models/user"
import { connectTestDb, disconnectTestDb } from "./setup-db"

vi.mock("next-auth", () => ({ default: vi.fn(() => vi.fn()), getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
vi.mock("@/lib/email", () => ({
  sendEmail: vi.fn().mockResolvedValue(true),
  getOrderConfirmationEmail: vi.fn().mockReturnValue({}),
  getAdminOrderNotificationEmail: vi.fn().mockReturnValue(""),
  getOrderStatusUpdateEmail: vi.fn().mockReturnValue({}),
}))
vi.mock("@/lib/shiprocket", () => ({
  autoCreateShiprocketOrder: vi.fn().mockResolvedValue(undefined),
  createShiprocketOrderForOrder: vi.fn().mockResolvedValue({ shiprocketOrderId: 777, shiprocketShipmentId: 888 }),
  cancelShiprocketOrder: vi.fn().mockResolvedValue(undefined),
  getShiprocketOrderStatus: vi.fn(),
}))
vi.mock("@/lib/shiprocket-webhooks", () => ({ notifyProductWebhook: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/whatsapp-order", () => ({ sendOrderConfirmationWhatsApp: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/meta-capi", () => ({
  getRequestMeta: vi.fn().mockReturnValue({ clientIp: "", userAgent: "", fbp: "", fbc: "", eventSourceUrl: "" }),
  sendCapiPurchaseEvent: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@/lib/syncUserContact", () => ({ syncUserContactFromOrder: vi.fn().mockResolvedValue(undefined) }))

import { getServerSession } from "next-auth"
import { postConfirmed, useFreeDelivery } from "./checkout-helpers"
import { sendEmail } from "@/lib/email"
import { getShiprocketOrderStatus } from "@/lib/shiprocket"
import { COD_ORDER_FILTER, codStateFilter, codStateOf, isCodOrder, newCodTracking } from "@/lib/cod-status"
import { markCodReceived, undoCodReceived } from "@/lib/cod-tracking"
import { backfillCodStatus } from "@/lib/cod-backfill"
import { indiaDay } from "@/lib/india-time"
import { upsertShiprocketCheckoutOrder } from "@/lib/shiprocket-checkout-order"
import { POST as webhookPOST } from "@/app/api/webhooks/shipment-updates/route"
import { POST as codPOST } from "@/app/api/admin/orders/cod-status/route"
import { GET as listGET } from "@/app/api/admin/orders/route"
import { PUT as cancellationPUT } from "@/app/api/admin/orders/[id]/cancellation/route"
import { POST as syncPOST } from "@/app/api/admin/orders/[id]/sync-shiprocket/route"
import { POST as customerCancelPOST } from "@/app/api/orders/[id]/cancel/route"
import { GET as customerGET } from "@/app/api/orders/[id]/route"
import { GET as customerListGET, POST as ordersPOST } from "@/app/api/orders/route"

const SECRET = "fake-webhook-secret"
const ADMIN = "admin@nezal.test"
const signIn = (email: string | null) => vi.mocked(getServerSession).mockResolvedValue(email ? ({ user: { email } } as any) : null)
const today = () => indiaDay(new Date())

beforeAll(async () => {
  vi.stubEnv("SHIPROCKET_WEBHOOK_SECRET", SECRET)
  await connectTestDb()
  await useFreeDelivery()
  await Order.init()
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await disconnectTestDb()
})
beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), User.deleteMany({}), Product.deleteMany({})])
  await User.create([{ email: ADMIN, name: "Admin", role: "admin" }, { email: "buyer@nezal.test", name: "Buyer", role: "user" }])
  signIn(ADMIN)
  vi.mocked(sendEmail).mockClear()
})

let seq = 0
const make = async (fields: Record<string, unknown> = {}): Promise<any> => {
  seq += 1
  return Order.create({
    orderNumber: `ORD-FAKE-${seq}`,
    items: [],
    totalAmount: 100,
    paymentMethod: "cod",
    paymentStatus: "pending",
    orderStatus: "processing",
    shippingStatus: "processing",
    guestEmail: "buyer@nezal.test",
    codTracking: newCodTracking(),
    ...fields,
  } as any)
}
const reload = (order: any) => Order.findById(order._id).lean<any>()
const state = async (order: any) => codStateOf(await reload(order))
const hook = (body: Record<string, unknown>, secret: string | null = SECRET) =>
  webhookPOST(new NextRequest("http://localhost/api/webhooks/shipment-updates", {
    method: "POST",
    headers: secret === null ? {} : { "x-api-key": secret },
    body: JSON.stringify(body),
  }))
const report = async (order: any, ...labels: string[]) => {
  for (const current_status of labels) {
    const res = await hook({ order_id: String(order._id), awb: "AWB1", current_status, is_return: 0 })
    expect(res.status).toBe(200)
  }
}
const cod = async (body: unknown) => {
  const res = await codPOST(new NextRequest("http://localhost/api/admin/orders/cod-status", { method: "POST", body: JSON.stringify(body) }))
  return { status: res.status, data: await res.json() }
}
const receive = (orders: any[], extra: object = {}) => cod({ action: "receive", orderIds: orders.map((o) => String(o._id)), date: today(), ...extra })
const undo = (orders: any[]) => cod({ action: "undo", orderIds: orders.map((o) => String(o._id)) })
const params = (order: any) => ({ params: Promise.resolve({ id: String(order._id) }) })

describe("placing an order", () => {
  const place = (paymentMethod: string, product: any) =>
    postConfirmed(ordersPOST, "/api/orders", {
      items: [{ product: String(product._id), quantity: 1 }],
      shippingAddress: { name: "Fake", email: "guest@nezal.test", phone: "9000000000", street: "1", city: "Mumbai", state: "MH", zipCode: "400001", country: "India" },
      totalAmount: 0,
      paymentMethod,
    })
  const product = () => Product.create({ name: "Fake", slug: "fake", price: 300, sku: "F1", stock: 50, numericId: 42, company: new mongoose.Types.ObjectId() })

  it("starts our own COD orders at To collect, and leaves prepaid ones alone", async () => {
    signIn(null)
    const p = await product()
    const codOrder = await Order.findById((await (await place("cod", p)).json()).orderId).lean<any>()
    expect(codOrder.codTracking).toMatchObject({ status: "to_collect", history: [{ to: "to_collect", by: "Order placed" }] })
    expect(codOrder.paymentStatus).toBe("pending")
    const prepaid = await Order.findById((await (await place("ccavenue", p)).json()).orderId).lean<any>()
    expect(prepaid.codTracking).toBeUndefined()
    expect(codStateOf(prepaid)).toBeNull()
  })

  const checkout = (extra: object) =>
    upsertShiprocketCheckoutOrder({
      order_id: `fake-oid-${++seq}`, fastrr_order_id: 900000 + seq, payment_status: "Pending", email: "guest@nezal.test", phone: "9000000000",
      total_amount_payable: 340, cod_charges: 40, cart_data: { items: [{ variant_id: "42000", quantity: 1 }] }, shipping_address: { first_name: "Fake", phone: "9000000000" }, ...extra,
    }, "webhook")

  it("does the same for Shiprocket checkout, once, and a repeat changes nothing", async () => {
    await product()
    const id = `fake-oid-repeat`
    const { order } = await checkout({ order_id: id, payment_type: "CASH_ON_DELIVERY" })
    expect(await state(order)).toBe("to_collect")
    await report(order, "DELIVERED")
    await checkout({ order_id: id, payment_type: "CASH_ON_DELIVERY" })
    const saved = await reload(order)
    expect(saved.codTracking.status).toBe("collected")
    expect(saved.codTracking.history).toHaveLength(2)

    expect((await reload((await checkout({ payment_type: "PREPAID", payment_status: "Success" })).order)).codTracking).toBeUndefined()
    const failed = (await checkout({ payment_type: "COD", payment_status: "Failed" })).order
    expect(codStateOf(await reload(failed))).toBeNull()
  })

  it("sets it when a checkout order turns out to be COD after it was saved", async () => {
    await product()
    const { order } = await checkout({ order_id: "fake-oid-late" })
    expect((await reload(order)).codTracking).toBeUndefined()
    await checkout({ order_id: "fake-oid-late", payment_type: "COD" })
    expect(await state(order)).toBe("to_collect")
  })
})

describe("Shiprocket updates", () => {
  it("moves To collect to Collected on delivery, without touching paymentStatus", async () => {
    const order = await make()
    await report(order, "PICKED UP", "IN TRANSIT", "OUT FOR DELIVERY")
    expect(await state(order)).toBe("to_collect")
    await report(order, "DELIVERED")
    const saved = await reload(order)
    expect(saved).toMatchObject({ shippingStatus: "delivered", orderStatus: "delivered", paymentStatus: "pending", awbCode: "AWB1" })
    expect(saved.codTracking).toMatchObject({ status: "collected", collectedAt: expect.any(Date) })
  })

  it("ignores repeated and late updates", async () => {
    const order = await make()
    await report(order, "DELIVERED")
    const before = await reload(order)
    await report(order, "DELIVERED", "PICKED UP", "IN TRANSIT", "OUT FOR DELIVERY", "RTO INITIATED", "CANCELLED", "NEW", "something else")
    const after = await reload(order)
    for (const field of ["shippingStatus", "orderStatus", "codTracking", "cancellation"]) expect(after[field]).toEqual(before[field])
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("counts delivery once when the same update arrives many times at once", async () => {
    const order = await make()
    await Promise.all(Array.from({ length: 8 }, () => report(order, "DELIVERED")))
    expect((await reload(order)).codTracking.history.map((h: any) => h.to)).toEqual(["to_collect", "collected"])
  })

  it("never changes Received", async () => {
    const order = await make()
    await receive([order], { reference: "REF-1" })
    const { codTracking } = await reload(order)
    await report(order, "IN TRANSIT", "DELIVERED", "DELIVERED", "RTO DELIVERED", "CANCELLED")
    expect((await reload(order)).codTracking).toEqual(codTracking)
  })

  it("moves returned parcels to Returned, and keeps them there", async () => {
    const order = await make()
    await report(order, "IN TRANSIT", "RTO INITIATED")
    expect(await state(order)).toBe("returned")
    await report(order, "OUT FOR DELIVERY", "RTO INITIATED", "DELIVERED", "DELIVERED")
    let saved = await reload(order)
    expect(saved.codTracking.status).toBe("returned")
    expect(saved.shippingStatus).toBe("rto_initiated")
    // Cash may have changed hands after all: flagged once for a person
    expect(saved.needsReview).toBe(true)
    expect(saved.reviewNotes).toHaveLength(1)
    await report(order, "RTO DELIVERED")
    saved = await reload(order)
    expect(saved.shippingStatus).toBe("rto_delivered")
    expect(saved.codTracking.history).toHaveLength(2)
  })

  it("corrects Collected when the parcel itself comes back to us", async () => {
    const order = await make()
    await report(order, "DELIVERED", "RTO DELIVERED", "DELIVERED")
    expect(await state(order)).toBe("returned")
  })

  it("leaves old orders Not set and prepaid orders without a status", async () => {
    const old = await make({ codTracking: undefined })
    const prepaid = await make({ paymentMethod: "razorpay", paymentStatus: "completed", codTracking: undefined })
    const checkoutPrepaid = await make({ paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "prepaid", paymentStatus: "completed", codTracking: undefined })
    for (const order of [old, prepaid, checkoutPrepaid]) {
      await report(order, "DELIVERED", "RTO DELIVERED")
      expect((await reload(order)).codTracking).toBeUndefined()
    }
    expect(await state(old)).toBe("not_set")
    expect(await state(prepaid)).toBeNull()
  })

  it("finds the order by Shiprocket's id or AWB, and never a random one", async () => {
    const noAwb = await make({ awbCode: null })
    const own = await make({ shiprocketOrderId: 501 })
    const checkout = await make({ paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "cod", shiprocketOrderId: 502, shiprocketLogisticsOrderId: 503 })
    const byAwb = await make({ awbCode: "AWB-9" })
    const send = async (body: object) => (await (await hook({ current_status: "DELIVERED", ...body })).json()).matched
    expect(await send({ order_id: "unknown" })).toBe(false)
    expect(await send({ order_id: "", awb: "" })).toBe(false)
    expect(await send({ order_id: "x_1", sr_order_id: 502 })).toBe(false) // a checkout id, not a shipment's
    expect(await state(noAwb)).toBe("to_collect")
    expect(await send({ order_id: "x_1", sr_order_id: 501 })).toBe(true)
    expect(await send({ order_id: "x_2", sr_order_id: 503 })).toBe(true)
    expect(await send({ order_id: "x_3", awb: "AWB-9" })).toBe(true)
    for (const order of [own, checkout, byAwb]) expect(await state(order)).toBe("collected")
  })

  it("ignores the parcel of a customer return, and reads shipment_status too", async () => {
    const order = await make()
    await hook({ order_id: String(order._id), current_status: "DELIVERED", is_return: 1 })
    expect(await state(order)).toBe("to_collect")
    await hook({ order_id: String(order._id), current_status: "", shipment_status: "Delivered", is_return: 0 })
    expect(await state(order)).toBe("collected")
  })

  it("rejects a wrong, missing or unconfigured secret", async () => {
    const order = await make()
    for (const secret of [null, "", "wrong"]) expect((await hook({ order_id: String(order._id), current_status: "DELIVERED" }, secret)).status).toBe(401)
    vi.stubEnv("SHIPROCKET_WEBHOOK_SECRET", "")
    expect((await hook({ order_id: String(order._id), current_status: "DELIVERED" }, "")).status).toBe(401)
    vi.stubEnv("SHIPROCKET_WEBHOOK_SECRET", SECRET)
    expect(await state(order)).toBe("to_collect")
  })

  it("applies a delivery found with Sync", async () => {
    const order = await make({ shiprocketOrderId: 601 })
    vi.mocked(getShiprocketOrderStatus).mockResolvedValue({ status: "DELIVERED", awb: null, courierName: null, raw: {} })
    const sync = () => syncPOST(new NextRequest("http://localhost/x", { method: "POST" }), params(order))
    expect((await (await sync()).json()).synced).toBe("delivered")
    expect((await (await sync()).json()).synced).toBe("no_change")
    expect(await state(order)).toBe("collected")
  })
})

describe("cancellations", () => {
  const adminAction = (order: any, action: string) =>
    cancellationPUT(new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify({ action }) }), params(order))
  const customerCancel = (order: any) =>
    customerCancelPOST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ reason: "Other" }) }), params(order))

  it("admin, customer and Shiprocket cancellations leave nothing to collect", async () => {
    const [byAdmin, byCustomer, byShiprocket] = [await make(), await make({ shippingStatus: "not_shipped" }), await make()]
    expect((await adminAction(byAdmin, "admin_cancel")).status).toBe(200)
    await report(byShiprocket, "CANCELLED")
    signIn("buyer@nezal.test")
    const res = await customerCancel(byCustomer)
    expect(res.status).toBe(200)
    expect(await res.text()).not.toContain("codTracking")
    for (const order of [byAdmin, byCustomer, byShiprocket]) {
      expect(await state(order)).toBe("returned")
      await report(order, "IN TRANSIT", "DELIVERED")
      const saved = await reload(order)
      expect(saved).toMatchObject({ orderStatus: "cancelled", shippingStatus: "cancelled", codTracking: { status: "returned" } })
    }
  })

  it("keeps Collected after a customer return, because Shiprocket still owes that money", async () => {
    const order = await make()
    await report(order, "DELIVERED")
    signIn("buyer@nezal.test")
    await customerCancel(order)
    signIn(ADMIN)
    await adminAction(order, "approve")
    await adminAction(order, "complete")
    expect(await state(order)).toBe("collected")
    expect((await receive([order])).data.updated).toHaveLength(1)
  })

  it("an old order without a status stays Not set when cancelled", async () => {
    const order = await make({ codTracking: undefined })
    await adminAction(order, "admin_cancel")
    expect(await state(order)).toBe("not_set")
  })
})

describe("admin: received and undo", () => {
  it("records the date, reference and who, and undo restores the earlier status", async () => {
    const order = await make()
    await report(order, "DELIVERED")
    const before = await reload(order)
    const { status, data } = await receive([order], { date: "2026-12-20", reference: "  UTR 123 " })
    // The order was placed after that date
    expect(status).toBe(200)
    expect(data).toMatchObject({ updated: [], skipped: [{ orderNumber: order.orderNumber, reason: expect.stringContaining("after the date given") }] })

    await receive([order], { reference: "  UTR 123 " })
    const saved = await reload(order)
    expect(saved.codTracking).toMatchObject({ status: "received", reference: "UTR 123", receivedBy: ADMIN, receivedFrom: "collected" })
    expect(indiaDay(saved.codTracking.receivedOn)).toBe(today())
    expect(saved.paymentStatus).toBe("pending")
    expect(saved.totalAmount).toBe(100)

    await undo([order])
    const after = await reload(order)
    expect(after.codTracking.status).toBe("collected")
    expect(after.codTracking.collectedAt).toEqual(before.codTracking.collectedAt)
    for (const field of ["receivedOn", "reference", "receivedBy", "receivedAt", "receivedFrom", "batch"]) expect(after.codTracking[field]).toBeUndefined()
    // The record of both stays
    expect(after.codTracking.history.map((h: any) => [h.to, h.by])).toEqual([
      ["to_collect", "Order placed"], ["collected", "Shiprocket update"], ["received", ADMIN], ["collected", ADMIN],
    ])
    expect(after.codTracking.history[2].reference).toBe("UTR 123")
  })

  it("updates many at once and says why the others were left", async () => {
    const good = await Promise.all(Array.from({ length: 30 }, () => make()))
    const already = await make(); await receive([already], { reference: "FIRST" })
    const returned = await make(); await report(returned, "RTO INITIATED")
    const prepaid = await make({ paymentMethod: "razorpay", paymentStatus: "completed", codTracking: undefined })
    const oldCancelled = await make({ codTracking: undefined, orderStatus: "cancelled" })
    const missing = { _id: new mongoose.Types.ObjectId() }
    const { data } = await receive([...good, already, returned, prepaid, oldCancelled, missing, good[0]], { reference: "BATCH" })
    expect(data.updated).toHaveLength(30)
    expect(data.skipped.map((s: any) => s.reason)).toEqual([
      "Already received", "Returned or cancelled, nothing to collect", "Not a COD order", "Returned or cancelled, nothing to collect", "Order not found",
    ])
    expect((await reload(already)).codTracking.reference).toBe("FIRST")
    expect((await reload(prepaid)).codTracking).toBeUndefined()

    const undone = await undo([...good, returned])
    expect(undone.data.updated).toHaveLength(30)
    expect(undone.data.skipped).toMatchObject([{ reason: "Not marked as received" }])
    expect(await Order.countDocuments(codStateFilter("to_collect") as any)).toBe(30)
    expect((await undo(good)).data.updated).toHaveLength(0)
  })

  it("confirms an old order without a status, and undo makes it Not set again", async () => {
    const old = await make({ codTracking: undefined })
    expect((await receive([old])).data.updated).toHaveLength(1)
    expect(await state(old)).toBe("received")
    await undo([old])
    expect(await state(old)).toBe("not_set")
  })

  it.each([
    [["DELIVERED"], "collected"],
    [["RTO INITIATED"], "returned"],
    [["DELIVERED", "RTO DELIVERED"], "returned"],
    [["IN TRANSIT"], "to_collect"],
    // Paid when Shiprocket cancelled it, so it was only flagged for review
    [["CANCELLED"], "to_collect"],
  ])("undo catches up with %j that arrived in the meantime", async (labels, expected) => {
    const order = await make()
    await receive([order])
    await report(order, ...labels)
    expect(await state(order)).toBe("received")
    await undo([order])
    expect(await state(order)).toBe(expected)
  })

  it("lets only one of two admins confirm the same order", async () => {
    const order = await make()
    const input = { orderIds: [String(order._id)], day: today() }
    const results = await Promise.all(["a", "b", "c"].map((admin) => markCodReceived({ ...input, reference: admin, admin })))
    expect(results.flatMap((r) => r.updated)).toHaveLength(1)
    expect((await reload(order)).codTracking.history).toHaveLength(2)
    const undone = await Promise.all(["a", "b"].map((admin) => undoCodReceived({ orderIds: input.orderIds, admin })))
    expect(undone.flatMap((r) => r.updated).length).toBeGreaterThan(0)
    expect((await reload(order)).codTracking.history).toHaveLength(3)
  })

  it("rejects bad input and changes nothing", async () => {
    const order = await make()
    const id = String(order._id)
    const tomorrow = indiaDay(new Date(Date.now() + 86400e3))
    for (const body of [
      null, {}, { action: "receive", orderIds: [] }, { action: "receive", orderIds: [{ $ne: null }], date: today() }, { action: "receive", orderIds: ["abc"], date: today() },
      { action: "receive", orderIds: [id] }, { action: "receive", orderIds: [id], date: "2026-02-31" }, { action: "receive", orderIds: [id], date: tomorrow },
      { action: "receive", orderIds: [id], date: today(), reference: { a: 1 } }, { action: "receive", orderIds: [id], date: today(), reference: "x".repeat(101) },
      { action: "delete", orderIds: [id] }, { action: "undo", orderIds: Array(501).fill(id) },
    ]) expect((await cod(body)).status, JSON.stringify(body)?.slice(0, 80)).toBe(400)
    expect(await state(order)).toBe("to_collect")
  })

  it("is for admins only, and customers never see it", async () => {
    const order = await make()
    await receive([order], { reference: "SECRET-REF" })
    for (const who of [null, "buyer@nezal.test", "nobody@nezal.test"]) {
      signIn(who)
      expect((await undo([order])).status).toBe(401)
      expect([401, 403, 404]).toContain((await listGET(new NextRequest("http://localhost/api/admin/orders?cod=received"))).status)
    }
    expect(await state(order)).toBe("received")
    signIn("buyer@nezal.test")
    for (const res of [await customerGET(new NextRequest("http://localhost/x"), params(order)), await customerListGET(new NextRequest("http://localhost/x"))]) {
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(text).toContain(order.orderNumber)
      expect(text).not.toMatch(/codTracking|SECRET-REF/)
    }
  })
})

describe("orders list", () => {
  it("filters by COD status, with search, and totals every status", async () => {
    await make({ totalAmount: 100 }); await make({ totalAmount: 250 })
    const collected = await make({ totalAmount: 400 }); await report(collected, "DELIVERED")
    const received = await make({ totalAmount: 1000 }); await receive([received])
    const returned = await make({ totalAmount: 70 }); await report(returned, "RTO DELIVERED")
    const old = await make({ totalAmount: 30, codTracking: undefined })
    const oldCheckout = await make({ totalAmount: 5, codTracking: undefined, paymentMethod: "shiprocket_checkout", shiprocketPaymentType: null, codCharge: 40 })
    await make({ totalAmount: 999, paymentMethod: "razorpay", paymentStatus: "completed", codTracking: undefined })

    const list = async (query: string) => {
      const res = await listGET(new NextRequest(`http://localhost/api/admin/orders?${query}`))
      return { status: res.status, ...(await res.json()) }
    }
    expect((await list("")).stats.cod).toEqual({
      to_collect: { count: 2, amount: 350 }, collected: { count: 1, amount: 400 }, received: { count: 1, amount: 1000 },
      returned: { count: 1, amount: 70 }, not_set: { count: 2, amount: 35 },
    })
    expect((await list("")).total).toBe(8)
    const numbers = async (query: string) => (await list(query)).orders.map((o: any) => o.orderNumber).sort()
    expect(await numbers("cod=collected")).toEqual([collected.orderNumber])
    expect(await numbers("cod=not_set")).toEqual([old.orderNumber, oldCheckout.orderNumber].sort())
    expect(await numbers(`cod=not_set&search=${old.orderNumber}`)).toEqual([old.orderNumber])
    expect(await numbers(`cod=received&search=${old.orderNumber}`)).toEqual([])
    expect((await list("cod=everything")).status).toBe(400)
  })

  it("the database filter and isCodOrder agree on every kind of order", async () => {
    for (const paymentMethod of ["cod", "razorpay", "ccavenue", "shiprocket_checkout"])
      for (const shiprocketPaymentType of ["cod", "prepaid", null])
        for (const paymentStatus of ["pending", "completed", "failed", "refunded"])
          for (const codCharge of [0, 40])
            for (const codTracking of [undefined, newCodTracking()]) await make({ paymentMethod, shiprocketPaymentType, paymentStatus, codCharge, codTracking })
    const all = await Order.find().lean<any[]>()
    const matched = new Set((await Order.find(COD_ORDER_FILTER as any).select("_id").lean()).map((o) => String(o._id)))
    expect(all.filter(isCodOrder).map((o) => String(o._id)).sort()).toEqual([...matched].sort())
    expect(matched.size).toBeGreaterThan(0)
  })
})

describe("script for old orders", () => {
  const DAY = 86400e3
  it("changes nothing in a dry run, then saves only what the data settles", async () => {
    const now = new Date()
    const old = (fields: object, days = 3) => make({ codTracking: undefined, createdAt: new Date(now.getTime() - days * DAY), ...fields })
    const cases: [any, string | null][] = [
      [await old({}), "to_collect"],
      [await old({ shippingStatus: "delivered", orderStatus: "delivered" }, 90), "collected"],
      [await old({ shippingStatus: "rto_delivered", orderStatus: "shipped" }, 90), "returned"],
      [await old({ shippingStatus: "cancelled", orderStatus: "cancelled", cancellation: { status: "completed", type: "cancel" } }), "returned"],
      [await old({ shippingStatus: "cancelled", orderStatus: "cancelled", cancellation: { status: "completed", type: "return" } }), null],
      [await old({ orderStatus: "delivered" }), null],
      [await old({ paymentStatus: "completed" }), null],
      [await old({}, 45), null],
    ]
    const received = await make(); await receive([received])
    const prepaid = await make({ paymentMethod: "razorpay", paymentStatus: "completed", codTracking: undefined })
    const orders = mongoose.connection.db!.collection("orders")
    const before = await orders.find().toArray()

    const dry = await backfillCodStatus(orders, { apply: false, now })
    expect(dry.plan).toHaveLength(cases.length)
    expect(dry.saved).toBe(0)
    expect(await orders.find().toArray()).toEqual(before)

    expect((await backfillCodStatus(orders, { apply: true, now })).saved).toBe(4)
    for (const [order, expected] of cases) {
      const saved = await reload(order)
      expect(codStateOf(saved)).toBe(expected ?? "not_set")
      expect(saved.totalAmount).toBe(100)
    }
    expect(await state(received)).toBe("received")
    expect((await reload(prepaid)).codTracking).toBeUndefined()
    expect((await backfillCodStatus(orders, { apply: true, now })).saved).toBe(0)
  })
})
