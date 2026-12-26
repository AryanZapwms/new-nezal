// Razorpay: the payment is started for the server's total, and the order saved
// after it is the one that was paid for.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import mongoose from "mongoose"
import { Coupon } from "@/lib/models/coupon"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { postJson, razorpayAnswer, useFreeDelivery } from "./checkout-helpers"
import { connectTestDb, disconnectTestDb } from "./setup-db"

process.env.RAZORPAY_KEY_ID = "test-key-id"
process.env.RAZORPAY_KEY_SECRET = "test-key-secret"
process.env.NEXTAUTH_SECRET = "test-secret"

vi.mock("next-auth", () => ({ getServerSession: vi.fn().mockResolvedValue(null) }))
vi.mock("@/lib/email", () => ({
  sendEmail: vi.fn().mockResolvedValue(true),
  getOrderConfirmationEmail: vi.fn().mockReturnValue({}),
  getAdminOrderNotificationEmail: vi.fn().mockReturnValue(""),
}))
vi.mock("@/lib/shiprocket", () => ({ autoCreateShiprocketOrder: vi.fn().mockResolvedValue(undefined), getShippingRate: vi.fn() }))
vi.mock("@/lib/shiprocket-webhooks", () => ({ notifyProductWebhook: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/meta-capi", () => ({ getRequestMeta: vi.fn().mockReturnValue({}), sendCapiPurchaseEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/syncUserContact", () => ({ syncUserContactFromOrder: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/whatsapp-order", () => ({ sendOrderConfirmationWhatsApp: vi.fn().mockResolvedValue(undefined) }))

// A stand-in for Razorpay: remembers the amount of each payment it started
const started = new Map<string, number>()
const create = vi.fn(async (options: any) => {
  const id = `order_${started.size + 1}`
  started.set(id, options.amount)
  return { id, ...options }
})
vi.mock("razorpay", () => ({
  default: class {
    orders = { create, fetch: async (id: string) => ({ id, amount: started.get(id) }) }
  },
}))

import { getShippingRate } from "@/lib/shiprocket"

let createPOST: typeof import("@/app/api/razorpay/create-order/route").POST
let verifyPOST: typeof import("@/app/api/razorpay/verify-payment/route").POST
let item: string

beforeAll(async () => {
  await connectTestDb()
  await Order.init()
  ;({ POST: createPOST } = await import("@/app/api/razorpay/create-order/route"))
  ;({ POST: verifyPOST } = await import("@/app/api/razorpay/verify-payment/route"))
})
afterAll(disconnectTestDb)

beforeEach(async () => {
  await Promise.all([Coupon, Order, Product].map((m: any) => m.deleteMany({})))
  await useFreeDelivery({ freeShippingThreshold: 650 })
  vi.mocked(getShippingRate).mockReset().mockResolvedValue({ cheapest: { rate: 84.02, freightCharge: 46.02, codCharge: 38, courierName: "Fake Courier" }, options: [] } as any)
  create.mockClear()
  const doc: any = await Product.create({ name: "Fake Tonic", slug: "fake-tonic", price: 333, sku: "FT", stock: 100, company: new mongoose.Types.ObjectId(), gstPercent: 18 } as any)
  item = String(doc._id)
})

const address = { name: "Fake", email: "guest@example.test", phone: "9876543210", street: "1 Test Road", city: "Mumbai", state: "MH", zipCode: "400001", country: "India" }
const start = async (body: object = {}) => {
  const res = await createPOST(postJson("/api/razorpay/create-order", { items: [{ product: item, quantity: 1 }], shippingAddress: address, ...body }))
  return { status: res.status, data: await res.json() }
}
const verify = async (body: object) => {
  const res = await verifyPOST(postJson("/api/razorpay/verify-payment", body))
  return { status: res.status, data: await res.json() }
}
const saved = (id: string) => Order.findById(id).lean<any>()

describe("starting a payment", () => {
  it("only for the total worked out on the server", async () => {
    for (const totalAmount of [1, 0, -5, 333, "379.02", undefined]) {
      const { status, data } = await start({ totalAmount, amount: 100 })
      expect([totalAmount, status, data.quote?.total]).toEqual([totalAmount, 409, 379.02])
      expect(data.quote.shippingAmount).toBe(46.02)
    }
    expect(create).not.toHaveBeenCalled()
    const { status, data } = await start({ totalAmount: 379.02 })
    expect(status).toBe(200)
    expect(data).toMatchObject({ amount: 37902, currency: "INR" })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("not for bad quantities, without a rate, or while Razorpay is off", async () => {
    for (const quantity of [0, -1, 1.5, "1", 1e9]) {
      expect((await start({ items: [{ product: item, quantity }], totalAmount: 379.02 })).status).toBe(400)
    }
    vi.mocked(getShippingRate).mockRejectedValue(new Error("fake outage"))
    expect(await start({ totalAmount: 333 })).toMatchObject({ status: 503, data: { code: "DELIVERY_RATE_UNAVAILABLE" } })
    await useFreeDelivery({ enableRazorpay: false })
    expect((await start({ totalAmount: 333 })).status).toBe(400)
    expect(create).not.toHaveBeenCalled()
  })

  it("not for a total of nothing", async () => {
    await useFreeDelivery()
    await Coupon.create({ code: "FAKEALL", discountType: "flat", discountValue: 333, maxUses: 10 } as any)
    expect((await start({ couponCode: "FAKEALL", totalAmount: 0 })).status).toBe(400)
    expect(create).not.toHaveBeenCalled()
  })
})

describe("after the payment", () => {
  it("saves the order that was paid for, whatever else is sent", async () => {
    const { data } = await start({ totalAmount: 379.02 })
    const paid = await verify({
      ...razorpayAnswer(data.id, "pay_a"),
      checkout: data.checkout,
      items: [{ product: item, quantity: 40, price: 1 }],
      totalAmount: 1,
      shippingAmount: 0,
      couponCode: "ANY",
      shippingAddress: { ...address, zipCode: "999999" },
    })
    expect(paid.status).toBe(200)
    const order = await saved(paid.data.orderId)
    expect(order).toMatchObject({
      totalAmount: 379.02, shippingAmount: 46.02, discountAmount: 0, couponCode: null, paymentMethod: "razorpay", paymentStatus: "completed",
      totalTaxableValue: 282.2, totalGstAmount: 50.8, shippingAddress: { zipCode: "400001" },
    })
    expect(order.items).toHaveLength(1)
    expect(order.items[0]).toMatchObject({ quantity: 1, price: 333 })
    expect(String(order.items[0].product)).toBe(item)
  })

  it("a price, product or rate that changes during the payment doesn't change the order", async () => {
    const { data } = await start({ totalAmount: 379.02 })
    await Product.updateOne({ _id: item }, { $set: { price: 500, isActive: false } })
    vi.mocked(getShippingRate).mockRejectedValue(new Error("fake outage"))
    const paid = await verify({ ...razorpayAnswer(data.id, "pay_b"), checkout: data.checkout })
    expect(paid.status).toBe(200)
    expect((await saved(paid.data.orderId)).totalAmount).toBe(379.02)
  })

  it("a coupon used up during the payment keeps its discount and is marked for an admin", async () => {
    await Coupon.create({ code: "FAKE10", discountType: "percentage", discountValue: 10, maxUses: 1 } as any)
    const { data } = await start({ couponCode: "FAKE10", totalAmount: 346.02 })
    await Coupon.updateOne({ code: "FAKE10" }, { $set: { usedCount: 1 } })
    const paid = await verify({ ...razorpayAnswer(data.id, "pay_c"), checkout: data.checkout })
    expect(paid.status).toBe(200)
    const order = await saved(paid.data.orderId)
    expect(order).toMatchObject({ couponCode: "FAKE10", discountAmount: 33, totalAmount: 346.02 })
    expect(order.couponDiscrepancy).toContain("FAKE10")
    expect((await Coupon.findOne({ code: "FAKE10" }))!.usedCount).toBe(1)
  })

  it("is refused without the signed order, with a changed one, or with another payment's", async () => {
    const small = (await start({ totalAmount: 379.02 })).data
    const large = (await start({ items: [{ product: item, quantity: 10 }], totalAmount: 3330 })).data
    const [body, signature] = small.checkout.split(".")
    const content = JSON.parse(Buffer.from(body, "base64url").toString())
    content.data.quote.lines[0].quantity = 10
    const changed = `${Buffer.from(JSON.stringify(content)).toString("base64url")}.${signature}`
    for (const checkout of [undefined, null, "", "x.y", changed, large.checkout]) {
      expect((await verify({ ...razorpayAnswer(small.id, "pay_d"), checkout })).status).toBe(400)
    }
    expect((await verify({ ...razorpayAnswer(small.id, "pay_d"), razorpaySignature: "0", checkout: small.checkout })).status).toBe(400)
    expect(await Order.countDocuments()).toBe(0)
  })

  it("the amount Razorpay holds has to match", async () => {
    const { data } = await start({ totalAmount: 379.02 })
    started.set(data.id, 100)
    expect((await verify({ ...razorpayAnswer(data.id, "pay_e"), checkout: data.checkout })).status).toBe(400)
    expect(await Order.countDocuments()).toBe(0)
  })

  it("asking twice for the same payment gives the same order", async () => {
    const { data } = await start({ totalAmount: 379.02 })
    const body = { ...razorpayAnswer(data.id, "pay_f"), checkout: data.checkout }
    const [first, second] = [await verify(body), await verify(body)]
    expect(second.data.orderId).toBe(first.data.orderId)
    expect(await Order.countDocuments()).toBe(1)
  })
})
