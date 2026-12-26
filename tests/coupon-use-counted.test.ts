// Coupon use must be counted by each checkout's own server code: the public
// /api/coupons/redeem route is admin only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import mongoose from "mongoose"
import { NextRequest } from "next/server"
import { Cart } from "@/lib/models/cart"
import { Coupon } from "@/lib/models/coupon"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { razorpayAnswer, useFreeDelivery } from "./checkout-helpers"
import { connectTestDb, disconnectTestDb } from "./setup-db"

process.env.RAZORPAY_KEY_ID = "test-key-id"
process.env.RAZORPAY_KEY_SECRET = "test-key-secret"
process.env.NEXTAUTH_SECRET = "test-secret"

vi.mock("next-auth", () => ({ getServerSession: vi.fn().mockResolvedValue(null) }))
vi.mock("@/lib/email", () => ({
  sendEmail: vi.fn().mockResolvedValue(true),
  getOrderConfirmationEmail: vi.fn().mockReturnValue(""),
  getAdminOrderNotificationEmail: vi.fn().mockReturnValue(""),
  getPaymentFailedEmail: vi.fn().mockReturnValue(""),
}))
vi.mock("@/lib/shiprocket", () => ({ autoCreateShiprocketOrder: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/meta-capi", () => ({
  getRequestMeta: vi.fn().mockReturnValue({}),
  sendCapiPurchaseEvent: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@/lib/syncUserContact", () => ({ syncUserContactFromOrder: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/whatsapp-order", () => ({ sendOrderConfirmationWhatsApp: vi.fn().mockResolvedValue(undefined) }))
vi.mock("razorpay", () => ({
  default: class {
    orders = {
      create: async (options: any) => ({ id: "order_1", ...options }),
      fetch: async () => ({ amount: 45000 }),
    }
  },
}))
vi.mock("@/lib/ccavenue", () => ({ decrypt: vi.fn(() => ""), parseCCAvenueResponse: vi.fn() }))
import { parseCCAvenueResponse } from "@/lib/ccavenue"

let ordersPOST: any, createPOST: any, verifyPOST: any, ccavenuePOST: any

beforeAll(async () => {
  await connectTestDb()
  await useFreeDelivery()
  ;({ POST: ordersPOST } = await import("@/app/api/orders/route"))
  ;({ POST: createPOST } = await import("@/app/api/razorpay/create-order/route"))
  ;({ POST: verifyPOST } = await import("@/app/api/razorpay/verify-payment/route"))
  ;({ POST: ccavenuePOST } = await import("@/app/api/ccavenue/response/route"))
})
afterAll(disconnectTestDb)

let product: string
beforeEach(async () => {
  await Promise.all([Cart, Coupon, Order, Product].map((m: any) => m.deleteMany({})))
  const doc = await Product.create({
    name: "Serum", slug: "serum", price: 500, company: new mongoose.Types.ObjectId(), sku: "S1", stock: 20,
  })
  product = String(doc._id)
  await Coupon.create({ code: "SAVE10", discountType: "percentage", discountValue: 10, maxUses: 100, usedCount: 0 })
})

const used = async () => (await Coupon.findOne({ code: "SAVE10" }))!.usedCount
const post = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
const order = (extra: object) => ({
  items: [{ product, quantity: 1, price: 500 }],
  shippingAddress: {
    name: "Test Customer", email: "guest@test.com", phone: "9876543210", street: "1 Main St",
    city: "Mumbai", state: "MH", zipCode: "400001", country: "India",
  },
  totalAmount: 450,
  couponCode: "SAVE10",
  ...extra,
})

describe("coupon use is counted once per real order", () => {
  it("cash on delivery", async () => {
    expect((await ordersPOST(post("/api/orders", order({ paymentMethod: "cod" })))).status).toBeLessThan(300)
    expect(await used()).toBe(1)
  })

  it("Razorpay", async () => {
    const { checkout } = await (await createPOST(post("/api/razorpay/create-order", order({})))).json()
    expect(await used()).toBe(0)
    const res = await verifyPOST(post("/api/razorpay/verify-payment", { ...razorpayAnswer("order_1", "pay_1"), checkout }))
    expect(res.status).toBe(200)
    expect(await used()).toBe(1)
  })

  it("CCAvenue: only once it's paid", async () => {
    await ordersPOST(post("/api/orders", order({ paymentMethod: "ccavenue" })))
    expect(await used()).toBe(0)
    const pending: any = await Order.findOne()
    vi.mocked(parseCCAvenueResponse).mockReturnValue({
      order_id: String(pending._id), order_status: "Success", amount: String(pending.totalAmount),
    } as any)
    const form = new FormData()
    form.set("encResp", "x")
    await ccavenuePOST(new NextRequest("http://localhost/api/ccavenue/response", { method: "POST", body: form }))
    expect(await used()).toBe(1)
  })
})
