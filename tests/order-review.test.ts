// "Needs review": a customer cancelling a paid order is flagged and the admin
// emailed once, and an admin can resolve a flag, with a note, without
// changing anything else.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"
import mongoose from "mongoose"
import { NextRequest } from "next/server"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { User } from "@/lib/models/user"
import { connectTestDb, disconnectTestDb } from "./setup-db"

vi.mock("next-auth", () => ({ default: vi.fn(() => vi.fn()), getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }))
vi.mock("@/lib/shiprocket", () => ({ cancelShiprocketOrder: vi.fn(), getShiprocketOrderStatus: vi.fn() }))
vi.mock("@/lib/ccavenue", () => ({ refundCCAvenueOrder: vi.fn() }))

import { getServerSession } from "next-auth"
import { sendEmail } from "@/lib/email"
import { cancelShiprocketOrder } from "@/lib/shiprocket"
import { refundCCAvenueOrder } from "@/lib/ccavenue"
import { newCodTracking } from "@/lib/cod-status"
import { PAID_CANCEL_NOTE } from "@/lib/orderCancellation"
import { REVIEW_NOTE_MAX } from "@/lib/order-review"
import { POST as customerCancelPOST } from "@/app/api/orders/[id]/cancel/route"
import { POST as reviewPOST } from "@/app/api/admin/orders/[id]/review/route"
import { POST as webhookPOST } from "@/app/api/webhooks/shipment-updates/route"
import { PUT as cancellationPUT } from "@/app/api/admin/orders/[id]/cancellation/route"
import { GET as listGET } from "@/app/api/admin/orders/route"

const SECRET = "fake-webhook-secret"
const ADMIN = "admin@nezal.test"
const BUYER = "buyer@nezal.test"
const SHOP = "shop-inbox@nezal.test"
const REASON = "Customer cancelled, refund needed"
const signIn = (email: string | null) => vi.mocked(getServerSession).mockResolvedValue(email ? ({ user: { email } } as any) : null)

beforeAll(async () => {
  vi.stubEnv("SHIPROCKET_WEBHOOK_SECRET", SECRET)
  await connectTestDb()
  await Order.init()
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await disconnectTestDb()
})
beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), User.deleteMany({}), Product.deleteMany({})])
  await User.create([
    { email: ADMIN, name: "Admin", role: "admin" }, { email: "second@nezal.test", name: "Second", role: "admin" }, { email: BUYER, name: "Buyer", role: "user" },
  ])
  vi.stubEnv("GMAIL_EMAIL", SHOP)
  signIn(BUYER)
  vi.mocked(sendEmail).mockReset().mockResolvedValue(true as any)
  vi.mocked(cancelShiprocketOrder).mockReset().mockResolvedValue(undefined as any)
  vi.mocked(refundCCAvenueOrder).mockReset()
})

let seq = 0
const make = async (fields: Record<string, unknown> = {}): Promise<any> => {
  seq += 1
  return Order.create({
    orderNumber: `ORD-FAKE-${seq}`, items: [], totalAmount: 413, guestName: "Asha Secret", guestPhone: "9111111111",
    shippingAddress: { name: "Asha Secret", phone: "9111111111", address: "7 Hidden Lane", city: "Pune" },
    paymentMethod: "cod", paymentStatus: "pending", orderStatus: "processing", shippingStatus: "processing",
    guestEmail: BUYER, shiprocketOrderId: 9000 + seq, codTracking: newCodTracking(),
    ...fields,
  } as any)
}
const prepaid = { codTracking: undefined, paymentStatus: "completed" }
const PAID: Record<string, Record<string, unknown>> = {
  ccavenue: { ...prepaid, paymentMethod: "ccavenue", ccavenueTrackingId: "FAKE-1" },
  razorpay: { ...prepaid, paymentMethod: "razorpay" },
  "Shiprocket prepaid": { ...prepaid, paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "prepaid" },
  "COD marked as paid": { paymentStatus: "completed" },
}
const reload = (order: any) => Order.findById(order._id).lean<any>()
const params = (id: unknown) => ({ params: Promise.resolve({ id: String(id) }) })
const post = (body: unknown, headers = {}) => new NextRequest("http://localhost/x", { method: "POST", headers, body: JSON.stringify(body) })
const cancel = (order: any) => customerCancelPOST(post({ reason: "Changed my mind" }), params(order._id))
const hook = (order: any, current_status = "CANCELLED") => webhookPOST(post({ order_id: String(order._id), current_status, is_return: 0 }, { "x-api-key": SECRET }))
const resolve = async (order: any, body: any = {}) => {
  const { reviewNotes } = (await reload(order)) ?? {}
  const res = await reviewPOST(post({ note: "Refunded by bank transfer", reasons: reviewNotes ?? [], ...body }), params(order._id))
  return { status: res.status, data: await res.json() }
}

describe("a customer cancels", () => {
  it.each(Object.entries(PAID))("a paid order: flagged, the admin emailed once, nothing refunded: %s", async (_name, fields) => {
    const order = await make({ ...fields, reviewNotes: ["Earlier note"] })
    const res = await cancel(order)
    expect(res.status).toBe(200)
    expect(await res.text()).not.toMatch(/needsReview|reviewNotes|refund needed/)

    expect(await reload(order)).toMatchObject({
      orderStatus: "cancelled", shippingStatus: "cancelled", paymentStatus: "completed", needsReview: true,
      reviewNotes: ["Earlier note", REASON], cancellation: { status: "completed", type: "cancel", reason: "Changed my mind" },
    })
    expect(refundCCAvenueOrder).not.toHaveBeenCalled()
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const email: any = vi.mocked(sendEmail).mock.calls[0][0]
    expect(email).toMatchObject({
      to: SHOP, subject: `Refund needed - ${order.orderNumber}`,
      text: `Customer cancelled, refund needed.\nOrder number: ${order.orderNumber}\nAmount: ₹413.00`,
    })
    expect(JSON.stringify(email)).not.toMatch(/Asha|9111111111|Hidden Lane|Pune|buyer@|Changed my mind/)
  })

  it("an unpaid order: as before, no flag and no email", async () => {
    for (const fields of [{}, { codTracking: undefined }, { codTracking: undefined, paymentMethod: "ccavenue" }, { codTracking: undefined, paymentMethod: "ccavenue", paymentStatus: "failed" }]) {
      const order = await make(fields)
      expect((await cancel(order)).status).toBe(200)
      expect(await reload(order)).toMatchObject({ orderStatus: "cancelled", needsReview: false, reviewNotes: [] })
    }
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("an order that was already refunded needs no refund", async () => {
    const order = await make({ ...PAID.razorpay, paymentStatus: "refunded" })
    expect((await cancel(order)).status).toBe(200)
    expect((await reload(order)).needsReview).toBe(false)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("a shipped paid order: still only a return request", async () => {
    const order = await make({ ...PAID.razorpay, awbCode: "AWB1", shippingStatus: "shipped" })
    expect((await (await cancel(order)).json()).type).toBe("return")
    expect(await reload(order)).toMatchObject({ orderStatus: "processing", needsReview: false, cancellation: { status: "requested", type: "return" } })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("flags and emails once when pressed many times and Shiprocket reports it back", async () => {
    const order = await make(PAID.ccavenue)
    vi.mocked(cancelShiprocketOrder).mockImplementation(async () => { await Promise.all([hook(order), hook(order)]) })
    const statuses = (await Promise.all(Array.from({ length: 5 }, () => cancel(order)))).map((r) => r.status)
    expect(statuses.filter((s) => s === 200)).toHaveLength(1)
    await hook(order)
    expect((await reload(order)).reviewNotes).toEqual([REASON])
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(refundCCAvenueOrder).not.toHaveBeenCalled()
  })

  it("a slow, failing or missing mail setup changes nothing for the customer", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(sendEmail).mockReturnValueOnce(new Promise(() => {}) as any).mockResolvedValueOnce(false as any)
    for (const inbox of [SHOP, SHOP, ""]) {
      vi.stubEnv("GMAIL_EMAIL", inbox)
      const order = await make(PAID.razorpay)
      expect((await cancel(order)).status).toBe(200)
      expect((await reload(order)).needsReview).toBe(true)
    }
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(error).toHaveBeenCalledWith(expect.stringContaining("no admin was emailed"))
    error.mockRestore()
  })

  it("asks to try again when the payment arrives at that moment, instead of missing the refund", async () => {
    const order = await make({ codTracking: undefined, paymentMethod: "ccavenue" })
    const stale = await Order.findById(order._id)
    await Order.updateOne({ _id: order._id }, { $set: { paymentStatus: "completed" } })
    const read = vi.spyOn(Order, "findById").mockResolvedValueOnce(stale as any)
    expect((await cancel(order)).status).toBe(409)
    read.mockRestore()
    expect((await reload(order)).orderStatus).toBe("processing")
    expect((await cancel(order)).status).toBe(200)
    expect((await reload(order)).needsReview).toBe(true)
  })
})

describe("an admin resolves", () => {
  beforeEach(() => signIn(ADMIN))

  it("records the note, who and when, and changes nothing else", async () => {
    const product = await Product.create({ name: "Fake", slug: "fake", price: 413, sku: "F1", stock: 7, numericId: 42, company: new mongoose.Types.ObjectId() } as any)
    const order = await make({ needsReview: true, reviewNotes: ["First", "Second"], items: [{ product: product._id, quantity: 1, price: 413 }] })
    const before = await reload(order)
    const { status, data } = await resolve(order, { note: "  Refunded by bank transfer  " })
    expect(status).toBe(200)
    const { needsReview, reviewNotes, reviewHistory, updatedAt, ...after } = await reload(order)
    expect({ needsReview, reviewNotes }).toEqual({ needsReview: false, reviewNotes: [] })
    expect(reviewHistory).toEqual([{ reasons: ["First", "Second"], note: "Refunded by bank transfer", by: ADMIN, at: expect.any(Date) }])
    expect(Math.abs(Date.now() - +reviewHistory[0].at)).toBeLessThan(10_000)
    expect(data).toMatchObject({ success: true, needsReview: false, reviewNotes: [], reviewHistory: [{ by: ADMIN }] })
    const { needsReview: _n, reviewNotes: _r, updatedAt: _u, ...rest } = before
    expect(after).toEqual(rest)
    expect((await Product.findById(product._id).lean<any>()).stock).toBe(7)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("can be flagged again later, with its own reason, and keeps the history", async () => {
    const order = await make(PAID.razorpay)
    await hook(order)
    expect((await resolve(order, { note: "Shiprocket mistake" })).status).toBe(200)
    await hook(order)
    expect(await reload(order)).toMatchObject({ needsReview: true, reviewNotes: [PAID_CANCEL_NOTE], reviewHistory: [{ note: "Shiprocket mistake" }] })
    signIn(BUYER)
    await cancel(order)
    signIn(ADMIN)
    expect((await reload(order)).reviewNotes).toEqual([PAID_CANCEL_NOTE, REASON])
    expect((await resolve(order)).status).toBe(200)
    expect((await reload(order)).reviewHistory.map((r: any) => [r.note, r.reasons.length])).toEqual([["Shiprocket mistake", 1], ["Refunded by bank transfer", 2]])
  })

  it("needs a real note, valid reasons and a real order", async () => {
    const order = await make({ needsReview: true, reviewNotes: ["Why"] })
    for (const body of [{ note: "" }, { note: "   " }, { note: undefined }, { note: { $ne: "" } }, { note: 5 }, { note: "x".repeat(REVIEW_NOTE_MAX + 1) }, { reasons: undefined }, { reasons: "Why" }, { reasons: [{ $ne: "" }] }, { reasons: { $ne: [] } }]) {
      expect((await resolve(order, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await reviewPOST(new NextRequest("http://localhost/x", { method: "POST", body: "not json" }), params(order._id))).status).toBe(400)
    for (const id of ["nope", new mongoose.Types.ObjectId()]) expect((await reviewPOST(post({ note: "x", reasons: [] }), params(id))).status).toBe(404)
    expect(await reload(order)).toMatchObject({ needsReview: true, reviewNotes: ["Why"] })
    expect((await resolve(order, { note: "x".repeat(REVIEW_NOTE_MAX) })).status).toBe(200)
  })

  it("lets only one of two admins resolve it, and never hides a reason nobody read", async () => {
    const order = await make({ needsReview: true, reviewNotes: ["Why"] })
    const both = await Promise.all([resolve(order, { reasons: ["Why"] }), resolve(order, { reasons: ["Why"] })])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await reload(order)).reviewHistory).toHaveLength(1)

    const other = await make({ needsReview: true, reviewNotes: ["Why", "New reason"] })
    const late = await resolve(other, { reasons: ["Why"] })
    expect(late).toMatchObject({ status: 409, data: { error: expect.stringContaining("new review reason") } })
    expect(await reload(other)).toMatchObject({ needsReview: true, reviewNotes: ["Why", "New reason"] })
  })

  it("works for flagged orders without any notes, old ones too", async () => {
    for (const change of [{ $set: { reviewNotes: [] } }, { $set: { reviewNotes: null } }, { $unset: { reviewNotes: 1 } }]) {
      const order = await make({ needsReview: true })
      await Order.collection.updateOne({ _id: order._id }, change as any)
      expect((await resolve(order)).status).toBe(200)
      expect((await reload(order)).needsReview).toBe(false)
    }
  })

  it("is for admins only", async () => {
    const order = await make({ needsReview: true, reviewNotes: ["Why"] })
    for (const who of [null, BUYER]) {
      signIn(who)
      expect((await resolve(order)).status).toBe(401)
    }
    expect((await reload(order)).needsReview).toBe(true)
  })

  it("an order cancelled by hand can be resolved afterwards", async () => {
    const order = await make(PAID.razorpay)
    await hook(order)
    await cancellationPUT(new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify({ action: "admin_cancel" }) }), params(order._id))
    expect((await resolve(order)).status).toBe(200)
    expect(await reload(order)).toMatchObject({ orderStatus: "cancelled", paymentStatus: "completed", needsReview: false })
  })
})

describe("orders list", () => {
  it("filters by Needs review, with COD status and search, and always counts all of them", async () => {
    signIn(ADMIN)
    const [a, b, c] = [await make({ needsReview: true }), await make({ ...PAID.razorpay, needsReview: true }), await make()]
    const list = async (query: string) => {
      const res = await listGET(new NextRequest(`http://localhost/api/admin/orders?${query}`))
      const data = await res.json()
      return { status: res.status, ids: (data.orders ?? []).map((o: any) => o._id).sort(), total: data.total, count: data.stats?.needsReview }
    }
    const ids = (...orders: any[]) => orders.map((o) => String(o._id)).sort()
    expect(await list("")).toMatchObject({ ids: ids(a, b, c), count: 2 })
    expect(await list("review=needed")).toMatchObject({ ids: ids(a, b), total: 2, count: 2 })
    expect(await list("review=needed&cod=to_collect")).toMatchObject({ ids: ids(a), count: 2 })
    expect(await list(`review=needed&search=${b.orderNumber}`)).toMatchObject({ ids: ids(b), count: 2 })
    expect((await list("review=other")).status).toBe(400)
    await resolve(a)
    expect(await list("review=needed")).toMatchObject({ ids: ids(b), count: 1 })
  })
})
