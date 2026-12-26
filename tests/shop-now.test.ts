// tests/shop-now.test.ts
//
// "Shop Now" checks out only the chosen item and never changes the saved cart:
//   - our order route (COD, CCAvenue) and Razorpay verify with buyNow: true
//     create the same order as before but don't link or convert the cart;
//     without buyNow they behave exactly as before
//   - /checkout/success/buy-now shows the order and leaves the cart active;
//     /checkout/success still converts it
//   - hidden and out-of-stock items are still refused
// Throwaway in-memory database, fake keys; nothing outside is called.

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest"
import mongoose from "mongoose"
import { NextRequest } from "next/server"
import { connectTestDb, disconnectTestDb } from "./setup-db"

process.env.RAZORPAY_KEY_ID = "fake-key-id"
process.env.RAZORPAY_KEY_SECRET = "fake-key-secret"
process.env.NEXTAUTH_SECRET = "fake-secret"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: vi.fn().mockResolvedValue(true),
}))
vi.mock("@/lib/mailer", () => ({ deliverMail: vi.fn().mockResolvedValue(true) }))
vi.mock("@/lib/shiprocket", () => ({
  autoCreateShiprocketOrder: vi.fn().mockResolvedValue(undefined),
  createShiprocketOrderForOrder: vi.fn().mockResolvedValue({ shiprocketOrderId: 777, shiprocketShipmentId: 888 }),
}))
vi.mock("@/lib/shiprocket-webhooks", () => ({ notifyProductWebhook: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/whatsapp-order", () => ({ sendOrderConfirmationWhatsApp: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/syncUserContact", () => ({ syncUserContactFromOrder: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/meta-capi", () => ({
  getRequestMeta: vi.fn().mockReturnValue({ clientIp: "", userAgent: "", fbp: "", fbc: "", eventSourceUrl: "" }),
  getRequestMetaFrom: vi.fn().mockReturnValue({ clientIp: "", userAgent: "", fbp: "", fbc: "" }),
  sendCapiPurchaseEvent: vi.fn().mockResolvedValue(undefined),
  sendCapiInitiateCheckoutEvent: vi.fn().mockResolvedValue(undefined),
}))
const razorpayOrdersFetch = vi.fn()
const razorpayOrdersCreate = vi.fn()
vi.mock("razorpay", () => {
  class MockRazorpay {
    orders = { fetch: razorpayOrdersFetch, create: razorpayOrdersCreate }
  }
  return { default: MockRazorpay }
})
// The Shiprocket success page reads cookies/headers and defers the Meta event
let cookieJar: Record<string, string> = {}
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (cookieJar[name] ? { name, value: cookieJar[name] } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}))

import { getServerSession } from "next-auth"
import { razorpayAnswer, useFreeDelivery } from "./checkout-helpers"
import { Product } from "@/lib/models/product"
import { Order } from "@/lib/models/order"
import { Cart } from "@/lib/models/cart"
import { User } from "@/lib/models/user"
import { CART_TOKEN_COOKIE } from "@/lib/cart-server"

let ordersPOST: typeof import("@/app/api/orders/route").POST
let razorpayCreatePOST: typeof import("@/app/api/razorpay/create-order/route").POST
let razorpayVerifyPOST: typeof import("@/app/api/razorpay/verify-payment/route").POST
let initiatePOST: typeof import("@/app/api/shiprocket/initiate-checkout/route").POST
let renderCheckoutSuccess: typeof import("@/app/checkout/success/checkout-success").renderCheckoutSuccess

beforeAll(async () => {
  await connectTestDb()
  await useFreeDelivery()
  await Promise.all([Order.init(), Cart.init()])
  ;({ POST: ordersPOST } = await import("@/app/api/orders/route"))
  ;({ POST: razorpayCreatePOST } = await import("@/app/api/razorpay/create-order/route"))
  ;({ POST: razorpayVerifyPOST } = await import("@/app/api/razorpay/verify-payment/route"))
  ;({ POST: initiatePOST } = await import("@/app/api/shiprocket/initiate-checkout/route"))
  ;({ renderCheckoutSuccess } = await import("@/app/checkout/success/checkout-success"))
})

afterAll(async () => {
  await disconnectTestDb()
})

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  await Promise.all([Product.deleteMany({}), Order.deleteMany({}), Cart.deleteMany({}), User.deleteMany({})])
  cookieJar = {}
  vi.mocked(getServerSession).mockReset()
  vi.mocked(getServerSession).mockResolvedValue(null)
  razorpayOrdersFetch.mockReset()
  razorpayOrdersCreate.mockReset().mockImplementation(async (options: any) => ({ id: "order_fake", ...options }))
  process.env.SHIPROCKET_CHECKOUT_API_KEY = "fake-checkout-key"
  process.env.SHIPROCKET_CHECKOUT_API_SECRET = "fake-checkout-secret"
  fetchMock = vi.fn(async (url: string) => {
    if (String(url).startsWith("https://checkout-api.shiprocket.com/")) {
      return new Response(JSON.stringify({ ok: true, result: { token: "fake-token", expires_at: null, data: { order_id: "x" } } }), {
        status: 200,
      })
    }
    return new Response("{}", { status: 404 })
  })
  vi.stubGlobal("fetch", fetchMock)
  vi.spyOn(console, "log").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const COMPANY = new mongoose.Types.ObjectId()
const CATEGORY = new mongoose.Types.ObjectId()
const GUEST_TOKEN = "fake-guest-token-1234567890"

const single = { size: "300ml", unit: "ml", quantity: 300, price: 300, stock: 40, sku: "FAKE-SN-300", weight: 0.35 }
const pack = {
  size: "Pack of 2 (300ml)", unit: "ml", quantity: 600, price: 600, discountPrice: 540, stock: 10, sku: "FAKE-SN-300-P2",
  weight: 0.7, packOf: 2, packBaseIndex: 0, packPricing: "percent", packPercentOff: 10, hidden: false,
}
const hiddenPack = {
  size: "Pack of 3 (300ml)", unit: "ml", quantity: 900, price: 900, discountPrice: 765, stock: 5, sku: "FAKE-SN-300-P3",
  weight: 1.05, packOf: 3, packBaseIndex: 0, packPricing: "percent", packPercentOff: 15, hidden: true,
}
const soldOut = { size: "100ml", unit: "ml", quantity: 100, price: 120, stock: 0, sku: "FAKE-SN-100", weight: 0.12 }

async function makeProduct(numericId = 601) {
  return Product.create({
    numericId, name: `Fake Shop Now Serum ${numericId}`, slug: `fake-shop-now-${numericId}`, description: "Fake",
    price: 300, image: "/x.jpg", company: COMPANY, category: CATEGORY, stock: 50, sku: `FAKE-SN-${numericId}`, weight: 0.35,
    gstPercent: 18, isActive: true, sizes: [single, pack, hiddenPack, soldOut],
  })
}

function jsonRequest(url: string, body: unknown, cookie?: string) {
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })
}

function shippingAddress() {
  return {
    name: "Fake Customer", email: "fake.customer@example.test", phone: "9876543210", street: "1 Test Road",
    city: "Mumbai", state: "MH", zipCode: "400001", country: "India",
  }
}

const sizeRef = (s: any) => ({ size: s.size, unit: s.unit, quantity: s.quantity, price: s.price, discountPrice: s.discountPrice, sku: s.sku })

// A saved cart holding two other lines, for a signed-in customer or a guest
async function savedCart(owner: { user?: mongoose.Types.ObjectId; guestToken?: string }, productId: mongoose.Types.ObjectId) {
  return Cart.create({
    ...owner,
    status: "active",
    items: [
      { product: productId, quantity: 3, selectedSize: sizeRef(single) },
      { product: productId, quantity: 1, selectedSize: sizeRef(pack) },
    ],
    lastActivityAt: new Date(),
  })
}

async function signIn() {
  const user = await User.create({ email: "fake.signed.in@example.test", name: "Fake Signed In", role: "user", isVerified: true })
  vi.mocked(getServerSession).mockResolvedValue({ user: { email: user.email } } as any)
  return user
}

const cartSnapshot = async (id: mongoose.Types.ObjectId) => {
  const cart: any = await Cart.findById(id).lean()
  return { status: cart.status, convertedOrderId: cart.convertedOrderId ?? null, items: cart.items.map((i: any) => `${i.selectedSize?.size}x${i.quantity}`) }
}

describe("our order route: Shop Now leaves the saved cart alone", () => {
  for (const who of ["signed-in", "guest"] as const) {
    it(`COD with buyNow (${who}): same order, cart untouched and unlinked`, async () => {
      const product = await makeProduct()
      const user = who === "signed-in" ? await signIn() : null
      const cart = await savedCart(user ? { user: user._id } : { guestToken: GUEST_TOKEN }, product._id)
      const before = await cartSnapshot(cart._id)

      const body = {
        items: [{ product: String(product._id), quantity: 2, selectedSize: sizeRef(pack) }],
        shippingAddress: shippingAddress(),
        paymentMethod: "cod",
        totalAmount: 1080,
      }
      const res = await ordersPOST(jsonRequest("/api/orders", { ...body, buyNow: true }, `${CART_TOKEN_COOKIE}=${GUEST_TOKEN}`))
      expect(res.status).toBe(201)
      expect(res.headers.get("set-cookie")).toBeNull()
      const order: any = await Order.findById((await res.json()).orderId).lean()
      expect(order.cartId).toBeNull()
      expect(order.items).toHaveLength(1)
      expect(order.items[0]).toMatchObject({ price: 540, quantity: 2 })
      expect(order.items[0].selectedSize.size).toBe("Pack of 2 (300ml)")
      expect(await cartSnapshot(cart._id)).toEqual(before)
      expect(before.status).toBe("active")

      // The same order without buyNow: same price and total, and the cart converts as before
      const normal = await ordersPOST(jsonRequest("/api/orders", body, `${CART_TOKEN_COOKIE}=${GUEST_TOKEN}`))
      expect(normal.status).toBe(201)
      const normalOrder: any = await Order.findById((await normal.json()).orderId).lean()
      for (const field of ["totalAmount", "shippingAmount", "codCharge", "discountAmount", "paymentStatus", "orderStatus", "totalGstAmount", "totalTaxableValue"]) {
        expect(order[field]).toEqual(normalOrder[field])
      }
      expect(String(normalOrder.cartId)).toBe(String(cart._id))
      expect(await cartSnapshot(cart._id)).toMatchObject({ status: "converted", convertedOrderId: normalOrder._id })
    })
  }

  it("CCAvenue with buyNow: the order isn't linked to the cart, so the payment callback can't convert it", async () => {
    const product = await makeProduct()
    const user = await signIn()
    const cart = await savedCart({ user: user._id }, product._id)
    const res = await ordersPOST(
      jsonRequest("/api/orders", {
        items: [{ product: String(product._id), quantity: 1, selectedSize: sizeRef(single) }],
        shippingAddress: shippingAddress(),
        paymentMethod: "ccavenue",
        totalAmount: 300,
        buyNow: true,
      })
    )
    expect(res.status).toBe(201)
    const order: any = await Order.findById((await res.json()).orderId).lean()
    expect(order.cartId).toBeNull()
    expect(order).toMatchObject({ paymentMethod: "ccavenue", paymentStatus: "pending", totalAmount: 300 })
    expect((await cartSnapshot(cart._id)).status).toBe("active")
  })

  it("only a real true counts: buyNow: \"true\" behaves like a normal checkout", async () => {
    const product = await makeProduct()
    const user = await signIn()
    const cart = await savedCart({ user: user._id }, product._id)
    const res = await ordersPOST(
      jsonRequest("/api/orders", {
        items: [{ product: String(product._id), quantity: 1, selectedSize: sizeRef(single) }],
        shippingAddress: shippingAddress(),
        paymentMethod: "cod",
        totalAmount: 300,
        buyNow: "true",
      })
    )
    expect(res.status).toBe(201)
    expect((await cartSnapshot(cart._id)).status).toBe("converted")
  })
})

describe("Razorpay verify: Shop Now leaves the saved cart alone", () => {
  const verifyBody = async (productId: string, extra = {}) => {
    const started = await razorpayCreatePOST(
      jsonRequest("/api/razorpay/create-order", {
        items: [{ product: productId, quantity: 1, selectedSize: sizeRef(pack) }],
        shippingAddress: shippingAddress(),
        totalAmount: 540,
      })
    )
    expect(started.status).toBe(200)
    return { ...razorpayAnswer("order_fake", "pay_fake"), checkout: (await started.json()).checkout, ...extra }
  }

  it("with buyNow: paid order created, cart untouched", async () => {
    const product = await makeProduct()
    const user = await signIn()
    const cart = await savedCart({ user: user._id }, product._id)
    const before = await cartSnapshot(cart._id)
    razorpayOrdersFetch.mockResolvedValue({ amount: 54000 })
    const res = await razorpayVerifyPOST(jsonRequest("/api/razorpay/verify-payment", await verifyBody(String(product._id), { buyNow: true })))
    expect(res.status).toBe(200)
    const order: any = await Order.findById((await res.json()).orderId).lean()
    expect(order).toMatchObject({ paymentStatus: "completed", orderStatus: "processing", totalAmount: 540, cartId: null })
    expect(await cartSnapshot(cart._id)).toEqual(before)
  })

  it("without buyNow: converts the cart as before", async () => {
    const product = await makeProduct()
    const user = await signIn()
    const cart = await savedCart({ user: user._id }, product._id)
    razorpayOrdersFetch.mockResolvedValue({ amount: 54000 })
    const res = await razorpayVerifyPOST(jsonRequest("/api/razorpay/verify-payment", await verifyBody(String(product._id))))
    expect(res.status).toBe(200)
    const order: any = await Order.findById((await res.json()).orderId).lean()
    expect(order).toMatchObject({ paymentStatus: "completed", totalAmount: 540 })
    expect(String(order.cartId)).toBe(String(cart._id))
    expect((await cartSnapshot(cart._id)).status).toBe("converted")
  })
})

describe("Shiprocket success pages", () => {
  async function confirmedShiprocketOrder(productId: mongoose.Types.ObjectId, oid: string): Promise<any> {
    return (Order as any).create({
      orderNumber: `SR-${oid}`,
      items: [{ product: productId, quantity: 1, price: 540, selectedSize: sizeRef(pack) }],
      totalAmount: 540,
      shippingAddress: shippingAddress(),
      paymentMethod: "shiprocket_checkout",
      paymentStatus: "completed",
      orderStatus: "processing",
      shiprocketPlatformOrderId: oid,
      shiprocketPaymentType: "prepaid",
    })
  }

  for (const who of ["signed-in", "guest"] as const) {
    it(`/checkout/success/buy-now shows the order and keeps the cart; /checkout/success still converts it (${who})`, async () => {
      const product = await makeProduct()
      const user = who === "signed-in" ? await signIn() : null
      cookieJar[CART_TOKEN_COOKIE] = GUEST_TOKEN
      const cart = await savedCart(user ? { user: user._id } : { guestToken: GUEST_TOKEN }, product._id)
      const before = await cartSnapshot(cart._id)

      await confirmedShiprocketOrder(product._id, "fakeoidbuynow1")
      const buyNowPage: any = await renderCheckoutSuccess(Promise.resolve({ oid: "fakeoidbuynow1", ost: "SUCCESS" }), { buyNow: true })
      expect(buyNowPage.props.buyNow).toBe(true)
      expect(buyNowPage.props.order.orderNumber).toBe("SR-fakeoidbuynow1")
      expect(await cartSnapshot(cart._id)).toEqual(before)

      const order = await confirmedShiprocketOrder(product._id, "fakeoidcart1")
      const cartPage: any = await renderCheckoutSuccess(Promise.resolve({ oid: "fakeoidcart1", ost: "SUCCESS" }), { buyNow: false })
      expect(cartPage.props.buyNow).toBe(false)
      expect(await cartSnapshot(cart._id)).toMatchObject({ status: "converted", convertedOrderId: order._id })
    })
  }

  it("the buy-now page keeps polling on its own address", async () => {
    vi.mocked(getServerSession).mockResolvedValue(null)
    // No order yet and Shiprocket's API isn't reachable (fake keys): the page polls
    const page: any = await renderCheckoutSuccess(Promise.resolve({ oid: "fakeoidnotyet", ost: "SUCCESS" }), { buyNow: true })
    expect(page.props.nextHref).toBe("/checkout/success/buy-now?oid=fakeoidnotyet&ost=SUCCESS&attempt=2")
    const cartPage: any = await renderCheckoutSuccess(Promise.resolve({ oid: "fakeoidnotyet", ost: "SUCCESS" }), { buyNow: false })
    expect(cartPage.props.nextHref).toBe("/checkout/success?oid=fakeoidnotyet&ost=SUCCESS&attempt=2")
  })
})

describe("Shop Now's single item is still checked", () => {
  it("starting Shiprocket checkout sends only that item, and refuses hidden or sold-out sizes", async () => {
    const product = await makeProduct()
    const ok = await initiatePOST(
      jsonRequest("/api/shiprocket/initiate-checkout", {
        cartItems: [{ productId: String(product._id), quantity: 2, selectedSize: { size: pack.size, sku: pack.sku } }],
        redirectPath: "/checkout/success/buy-now",
      })
    )
    expect(ok.status).toBe(200)
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/api/v1/access-token/checkout"))
    const sent = JSON.parse(String(call![1].body))
    expect(sent.cart_data.items).toEqual([{ variant_id: "601001", quantity: 2 }])
    expect(sent.redirect_url).toMatch(/\/checkout\/success\/buy-now$/)

    for (const size of [hiddenPack, soldOut]) {
      fetchMock.mockClear()
      const refused = await initiatePOST(
        jsonRequest("/api/shiprocket/initiate-checkout", {
          cartItems: [{ productId: String(product._id), quantity: 1, selectedSize: { size: size.size, sku: size.sku } }],
          redirectPath: "/checkout/success/buy-now",
        })
      )
      expect(refused.status).toBe(400)
      expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("https://checkout-api.shiprocket.com/"))).toBe(false)
    }
  })

  it("our order route refuses a hidden size with buyNow too", async () => {
    const product = await makeProduct()
    const res = await ordersPOST(
      jsonRequest("/api/orders", {
        items: [{ product: String(product._id), quantity: 1, selectedSize: sizeRef(hiddenPack) }],
        shippingAddress: shippingAddress(),
        paymentMethod: "cod",
        totalAmount: 765,
        buyNow: true,
      })
    )
    expect(res.status).toBe(400)
    expect(await Order.countDocuments()).toBe(0)
  })
})
