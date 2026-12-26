// Cancellations: what Shiprocket may cancel by itself, what is only flagged,
// and one cancellation, refund request and email however many arrive together.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"
import { NextRequest } from "next/server"
import { Order } from "@/lib/models/order"
import { User } from "@/lib/models/user"
import { connectTestDb, disconnectTestDb } from "./setup-db"

vi.mock("next-auth", () => ({ default: vi.fn(() => vi.fn()), getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }))
vi.mock("@/lib/shiprocket", () => ({ cancelShiprocketOrder: vi.fn(), getShiprocketOrderStatus: vi.fn() }))
vi.mock("@/lib/ccavenue", () => ({ refundCCAvenueOrder: vi.fn() }))

import { getServerSession } from "next-auth"
import { sendEmail } from "@/lib/email"
import { cancelShiprocketOrder, getShiprocketOrderStatus } from "@/lib/shiprocket"
import { refundCCAvenueOrder } from "@/lib/ccavenue"
import { newCodTracking, paymentTaken, UNPAID_COD_FILTER, isCodOrder } from "@/lib/cod-status"
import { finalizeOrderCancellation } from "@/lib/orderCancellation"
import { getOrderCancelledEmail } from "@/lib/email-templates"
import { POST as webhookPOST } from "@/app/api/webhooks/shipment-updates/route"
import { PUT as cancellationPUT } from "@/app/api/admin/orders/[id]/cancellation/route"
import { POST as syncPOST } from "@/app/api/admin/orders/[id]/sync-shiprocket/route"
import { POST as customerCancelPOST } from "@/app/api/orders/[id]/cancel/route"

const SECRET = "fake-webhook-secret"
const NO_PAYMENT = /no payment was collected/i
const signIn = (email: string) => vi.mocked(getServerSession).mockResolvedValue({ user: { email } } as any)

beforeAll(async () => {
  vi.stubEnv("SHIPROCKET_WEBHOOK_SECRET", SECRET)
  vi.stubEnv("GMAIL_EMAIL", "shop@nezal.test")
  await connectTestDb()
  await Order.init()
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await disconnectTestDb()
})
beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), User.deleteMany({})])
  await User.create([{ email: "admin@nezal.test", name: "Admin", role: "admin" }, { email: "buyer@nezal.test", name: "Buyer", role: "user" }])
  signIn("admin@nezal.test")
  vi.mocked(sendEmail).mockReset().mockResolvedValue(true as any)
  vi.mocked(cancelShiprocketOrder).mockReset().mockResolvedValue(undefined as any)
  vi.mocked(refundCCAvenueOrder).mockReset().mockResolvedValue({ success: true, raw: { fake: true } })
})

let seq = 0
const make = async (fields: Record<string, unknown> = {}): Promise<any> => {
  seq += 1
  return Order.create({
    orderNumber: `ORD-FAKE-${seq}`, items: [], totalAmount: 413,
    paymentMethod: "cod", paymentStatus: "pending", orderStatus: "processing", shippingStatus: "processing",
    guestEmail: "buyer@nezal.test", shiprocketOrderId: 9000 + seq, codTracking: newCodTracking(),
    ...fields,
  } as any)
}
const prepaid = { codTracking: undefined, paymentStatus: "completed" }
const PAID: Record<string, Record<string, unknown>> = {
  ccavenue: { ...prepaid, paymentMethod: "ccavenue", ccavenueTrackingId: "FAKE-1" },
  razorpay: { ...prepaid, paymentMethod: "razorpay" },
  "Shiprocket prepaid": { ...prepaid, paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "prepaid", shiprocketLogisticsOrderId: 8001 },
  "COD marked as paid by hand": { paymentStatus: "completed" },
  "COD with cash collected": { codTracking: { status: "collected" } },
  "COD with cash received": { codTracking: { status: "received" } },
}
const reload = (order: any) => Order.findById(order._id).lean<any>()
const params = (order: any) => ({ params: Promise.resolve({ id: String(order._id) }) })
const hook = async (order: any, body: Record<string, unknown> = { current_status: "CANCELLED" }) => {
  const res = await webhookPOST(new NextRequest("http://localhost/x", {
    method: "POST", headers: { "x-api-key": SECRET }, body: JSON.stringify({ order_id: String(order._id), is_return: 0, ...body }),
  }))
  expect(res.status).toBe(200)
  return (await res.json()).synced
}
const admin = (order: any, action = "admin_cancel") =>
  cancellationPUT(new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify({ action, adminNote: "note" }) }), params(order))
const customer = (order: any) =>
  customerCancelPOST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ reason: "Other" }) }), params(order))
const sync = async (order: any, status = "CANCELED") => {
  vi.mocked(getShiprocketOrderStatus).mockResolvedValue({ status, awb: null, courierName: null, raw: {} })
  return (await syncPOST(new NextRequest("http://localhost/x", { method: "POST" }), params(order))).json()
}
const emailText = () => JSON.stringify(vi.mocked(sendEmail).mock.calls)

describe("what Shiprocket may cancel", () => {
  it("cancels an unpaid COD order, with one truthful email", async () => {
    const order = await make({ cancellation: { status: "requested", type: "return", reason: "Other", note: "please" } })
    expect(await hook(order)).toBe("cancellation")
    expect(await reload(order)).toMatchObject({
      orderStatus: "cancelled", shippingStatus: "cancelled", needsReview: false, codTracking: { status: "returned" },
      cancellation: { status: "completed", type: "cancel", reason: "Other", note: "please", refund: { status: "not_applicable" } },
    })
    expect(await hook(order)).toBe("none")
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(cancelShiprocketOrder).not.toHaveBeenCalled()
  })

  it.each([
    ["an order status we don't follow", "READY TO SHIP"], ["an order status that went back", "NEW"], ["an empty order status", ""], ["no order status", undefined],
  ])("does nothing when only a shipment is cancelled: %s", async (_name, current_status) => {
    for (const fields of [{}, PAID.ccavenue]) {
      const order = await make(fields)
      await hook(order, { current_status, shipment_status: "CANCELLED" })
      expect(await reload(order)).toMatchObject({ orderStatus: "processing", shippingStatus: "processing", needsReview: false, cancellation: { status: "none" } })
    }
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("still reads a delivery from the shipment status", async () => {
    const order = await make()
    await hook(order, { current_status: "", shipment_status: "Delivered" })
    expect((await reload(order)).codTracking.status).toBe("collected")
  })

  it.each(Object.entries(PAID))("only flags a paid order, once, and says why: %s", async (_name, fields) => {
    const order = await make(fields)
    const before = await reload(order)
    for (let i = 0; i < 3; i++) expect(await hook(order)).toBe("needs_review")
    expect((await sync(order)).synced).toBe("needs_review")
    const after = await reload(order)
    for (const field of ["orderStatus", "shippingStatus", "paymentStatus", "cancellation", "codTracking"]) expect(after[field]).toEqual(before[field])
    expect(after.needsReview).toBe(true)
    expect(after.reviewNotes).toEqual([expect.stringMatching(/Shiprocket cancelled this order, but the customer has already paid/)])
    expect(sendEmail).not.toHaveBeenCalled()
    expect(refundCCAvenueOrder).not.toHaveBeenCalled()
  })

  it("flags an unpaid online order too, without calling it paid", async () => {
    const order = await make({ codTracking: undefined, paymentMethod: "ccavenue" })
    expect(await hook(order)).toBe("needs_review")
    expect((await reload(order)).reviewNotes).toEqual([expect.stringContaining("not recorded as cash on delivery")])
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("ignores a late cancellation, from the webhook and from Sync", async () => {
    for (const fields of [
      { orderStatus: "delivered", shippingStatus: "delivered" }, { orderStatus: "delivered" }, { orderStatus: "shipped", shippingStatus: "rto_delivered" },
      { cancellation: { status: "approved", type: "return", reason: "Other" } }, { ...PAID.razorpay, orderStatus: "delivered" },
    ]) {
      const order = await make(fields)
      const before = await reload(order)
      expect(await hook(order)).toBe("none")
      expect((await sync(order)).synced).toBe("no_change")
      expect(await reload(order)).toEqual(before)
    }
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("Sync cancels an unpaid COD order by the same rules", async () => {
    const order = await make()
    expect(await sync(order)).toMatchObject({ synced: "cancellation", order: { orderStatus: "cancelled" } })
    expect((await sync(order)).synced).toBe("no_change")
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })
})

describe("an admin cancelling by hand", () => {
  it("still cancels in Shiprocket, refunds CCAvenue and emails, in a flagged order too", async () => {
    const order = await make(PAID.ccavenue)
    await hook(order)
    vi.mocked(refundCCAvenueOrder).mockImplementation(async () => {
      // Already saved when the request goes out, so nothing else can send another
      expect(await reload(order)).toMatchObject({ orderStatus: "cancelled", cancellation: { refund: { status: "initiated", amount: 413 } } })
      return { success: true, raw: { fake: true } }
    })
    const res = await admin(order)
    expect(res.status).toBe(200)
    expect((await res.json()).order).toMatchObject({
      orderStatus: "cancelled", shippingStatus: "cancelled", paymentStatus: "refunded",
      cancellation: { status: "completed", type: "cancel", reason: "Cancelled by admin", adminNote: "note", refund: { status: "success", refundRefNo: expect.stringContaining(String(order._id)), completedAt: expect.any(String) } },
    })
    expect(cancelShiprocketOrder).toHaveBeenCalledExactlyOnceWith(order.shiprocketOrderId)
    expect(refundCCAvenueOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ referenceNo: "FAKE-1", refundAmount: 413 }))
    expect(emailText()).toContain("has been initiated to your original payment method")
    expect((await admin(order)).status).toBe(400)
  })

  it("goes on when Shiprocket or the refund fails, and records it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(cancelShiprocketOrder).mockRejectedValue(new Error("down"))
    const [refused, threw] = [await make(PAID.ccavenue), await make(PAID.ccavenue)]
    vi.mocked(refundCCAvenueOrder).mockResolvedValueOnce({ success: false, errorDesc: "refused", raw: {} }).mockRejectedValueOnce(new Error("unreadable"))
    for (const order of [refused, threw]) expect((await admin(order)).status).toBe(200)
    expect(await reload(refused)).toMatchObject({ orderStatus: "cancelled", paymentStatus: "completed", cancellation: { refund: { status: "failed", failureReason: "refused" } } })
    expect(await reload(threw)).toMatchObject({ orderStatus: "cancelled", paymentStatus: "completed", cancellation: { refund: { status: "failed", failureReason: "unreadable" } } })
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(emailText()).not.toMatch(NO_PAYMENT)
    vi.mocked(console.error).mockRestore()
  })

  it("still refuses delivered orders", async () => {
    expect((await admin(await make({ orderStatus: "delivered" }))).status).toBe(400)
    expect(sendEmail).not.toHaveBeenCalled()
  })
})

describe("arriving together", () => {
  it("many updates and syncs at once cancel and email once", async () => {
    const order = await make()
    const results = await Promise.all([...Array.from({ length: 8 }, () => hook(order)), ...Array.from({ length: 4 }, async () => (await sync(order)).synced)])
    expect(results.filter((r) => r === "cancellation")).toHaveLength(1)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect((await reload(order)).codTracking.history).toHaveLength(2)
  })

  it("an admin and Shiprocket at once: one cancellation, one email", async () => {
    for (let i = 0; i < 5; i++) {
      vi.mocked(sendEmail).mockClear()
      const order = await make()
      await Promise.all([admin(order), hook(order), hook(order), admin(order)])
      expect(sendEmail).toHaveBeenCalledTimes(1)
      expect((await reload(order)).orderStatus).toBe("cancelled")
    }
  })

  it("several admins at once: one refund request and one email", async () => {
    const order = await make(PAID.ccavenue)
    const statuses = (await Promise.all([admin(order), hook(order), admin(order), admin(order)])).filter((r): r is Response => typeof r !== "string").map((r) => r.status)
    expect(statuses.filter((s) => s === 200)).toHaveLength(1)
    expect(refundCCAvenueOrder).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect((await reload(order)).paymentStatus).toBe("refunded")
  })

  it("Shiprocket reporting our own cancellation back while it runs changes nothing", async () => {
    for (const fields of [{}, PAID.ccavenue]) {
      const order = await make(fields)
      vi.mocked(cancelShiprocketOrder).mockImplementationOnce(async () => { expect(await hook(order)).toBe("none") })
      expect((await admin(order)).status).toBe(200)
      expect(await reload(order)).toMatchObject({ needsReview: false, cancellation: { reason: "Cancelled by admin" } })
    }
    expect(refundCCAvenueOrder).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledTimes(2)
  })

  it("the same for a customer's cancellation, which emails the customer nothing, even if pressed twice", async () => {
    signIn("buyer@nezal.test")
    for (const fields of [{}, PAID.razorpay]) {
      const order = await make(fields)
      vi.mocked(cancelShiprocketOrder).mockClear().mockImplementationOnce(async () => { expect(await hook(order)).toBe("none") })
      const statuses = (await Promise.all([customer(order), customer(order)])).map((r) => r.status).sort()
      expect(statuses[0]).toBe(200)
      expect([400, 409]).toContain(statuses[1])
      expect(cancelShiprocketOrder).toHaveBeenCalledTimes(1)
      expect(await reload(order)).toMatchObject({ orderStatus: "cancelled", cancellation: { status: "completed", reason: "Other" } })
    }
    // The paid one: the admin is told once (tests/order-review.test.ts)
    expect(vi.mocked(sendEmail).mock.calls.map(([email]: any[]) => email.to)).toEqual(["shop@nezal.test"])
  })

  it("a completed return refunds and emails once", async () => {
    const order = await make({ ...PAID.ccavenue, orderStatus: "delivered", shippingStatus: "delivered", cancellation: { status: "approved", type: "return", reason: "Other" } })
    await Promise.all([admin(order, "complete"), admin(order, "complete")])
    await admin(order, "complete")
    expect(refundCCAvenueOrder).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect((await reload(order)).cancellation).toMatchObject({ type: "return", status: "completed" })
  })

  it("does not cancel an order whose payment arrived after it was read", async () => {
    const order = await make({ codTracking: undefined, paymentMethod: "ccavenue" })
    await Order.updateOne({ _id: order._id }, { $set: { paymentStatus: "completed", ccavenueTrackingId: "FAKE-2" } })
    expect(await finalizeOrderCancellation(order, { reason: "x" })).toEqual({ cancelled: false, refundInitiated: false })
    expect((await reload(order)).orderStatus).toBe("processing")
    expect(sendEmail).not.toHaveBeenCalled()
  })
})

describe("telling the customer about the payment", () => {
  const text = (paid: "yes" | "no" | "unknown", refundInitiated = false) =>
    JSON.stringify(getOrderCancelledEmail({ customerName: "Fake", orderNumber: "ORD-FAKE", totalAmount: 413, refundInitiated, paid }))

  it("says no payment was collected only when that is certain", () => {
    expect(text("no")).toMatch(NO_PAYMENT)
    for (const email of [text("yes"), text("unknown"), text("yes", true)]) expect(email).not.toMatch(NO_PAYMENT)
    expect(text("yes")).toContain("We have your payment of")
  })

  it.each(Object.entries(PAID))("never says it to a paid order cancelled by an admin: %s", async (_name, fields) => {
    vi.mocked(refundCCAvenueOrder).mockResolvedValue({ success: false, errorDesc: "refused", raw: {} })
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    await admin(await make(fields))
    error.mockRestore()
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(emailText()).toContain("We have your payment of")
    expect(emailText()).not.toMatch(NO_PAYMENT)
  })

  it("nor for a returned COD order that was paid for on delivery", async () => {
    for (const fields of [{ orderStatus: "delivered", shippingStatus: "delivered", codTracking: undefined }, { orderStatus: "shipped", shippingStatus: "shipped" }]) {
      await admin(await make({ ...fields, cancellation: { status: "approved", type: "return", reason: "Other" } }), "complete")
    }
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(emailText()).not.toMatch(NO_PAYMENT)
  })

  it("paymentTaken and the database filter agree", async () => {
    const methods = [{ paymentMethod: "cod" }, { paymentMethod: "ccavenue" }, { paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "cod" }, { paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "prepaid" }, { paymentMethod: "shiprocket_checkout", codCharge: 50 }]
    const docs = methods.flatMap((m) => ["pending", "completed", "failed", "refunded"].flatMap((paymentStatus) =>
      [undefined, "to_collect", "collected", "received", "returned"].map((status) => ({ ...m, paymentStatus, codTracking: status && { status }, orderNumber: `F-${(seq += 1)}`, items: [], totalAmount: 1 }))))
    await Order.insertMany(docs as any)
    const all = await Order.find({}).lean<any[]>()
    const found = new Set((await Order.find(UNPAID_COD_FILTER as any).lean<any[]>()).map((o) => String(o._id)))
    expect(all).toHaveLength(100)
    for (const o of all) expect(found.has(String(o._id))).toBe(isCodOrder(o) && paymentTaken(o) === "no")
  })
})
