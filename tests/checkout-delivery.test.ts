// Delivery and COD charges of our own checkout: the page asks
// /api/shipping-rate, the order works both out again on the server.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import mongoose from "mongoose"
import { Coupon } from "@/lib/models/coupon"
import { Order } from "@/lib/models/order"
import { PaymentSettings } from "@/lib/models/payment-settings"
import { Product } from "@/lib/models/product"
import { codChargeFor, isDeliveryFree, NOT_SERVICEABLE, offeredPaymentMethods, RATE_UNAVAILABLE, roundMoney } from "@/lib/checkout-math"
import { postJson } from "./checkout-helpers"
import { connectTestDb, disconnectTestDb } from "./setup-db"

process.env.NEXTAUTH_SECRET = "test-secret"

vi.mock("next-auth", () => ({ getServerSession: vi.fn().mockResolvedValue(null) }))
vi.mock("@/lib/email", () => ({
  sendEmail: vi.fn().mockResolvedValue(true),
  getOrderConfirmationEmail: vi.fn().mockReturnValue({}),
  getAdminOrderNotificationEmail: vi.fn().mockReturnValue(""),
}))
vi.mock("@/lib/shiprocket", () => ({ autoCreateShiprocketOrder: vi.fn().mockResolvedValue(undefined), getShippingRate: vi.fn() }))
vi.mock("@/lib/meta-capi", () => ({ getRequestMeta: vi.fn().mockReturnValue({}), sendCapiPurchaseEvent: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/syncUserContact", () => ({ syncUserContactFromOrder: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/whatsapp-order", () => ({ sendOrderConfirmationWhatsApp: vi.fn().mockResolvedValue(undefined) }))

import { getShippingRate } from "@/lib/shiprocket"

let ordersPOST: typeof import("@/app/api/orders/route").POST
let ratePOST: typeof import("@/app/api/shipping-rate/route").POST
let item: string

beforeAll(async () => {
  await connectTestDb()
  await Order.init()
  ;({ POST: ordersPOST } = await import("@/app/api/orders/route"))
  ;({ POST: ratePOST } = await import("@/app/api/shipping-rate/route"))
})
afterAll(disconnectTestDb)

const quoteOf = (freightCharge: any, codCharge: any = 38): any => ({
  cheapest: { rate: 84.02, freightCharge, codCharge, courierName: "Fake Courier", etd: "Dec 30", courierId: 1 },
  options: [],
})
const settings = async (extra: object = {}) => {
  await PaymentSettings.deleteMany({})
  await PaymentSettings.create({ enableCOD: true, enableCCAvenue: true, enableRazorpay: false, freeShippingEnabled: true, freeShippingThreshold: 650, codFeeEnabled: true, codFeeType: "flat", codFeeValue: 50, ...extra })
}

beforeEach(async () => {
  await Promise.all([Coupon, Order, Product].map((m: any) => m.deleteMany({})))
  await settings()
  vi.mocked(getShippingRate).mockReset().mockResolvedValue(quoteOf(46.02))
  const doc: any = await Product.create({
    name: "Fake Tonic", slug: "fake-tonic", price: 333, sku: "FT", stock: 100, company: new mongoose.Types.ObjectId(), weight: 0.4,
    sizes: [
      { size: "100", unit: "ml", quantity: 100, price: 333, stock: 50, sku: "FT-100", weight: 0.2, length: 5, breadth: 6, height: 7 },
      { size: "Pack of 2 (100ml)", unit: "ml", quantity: 200, price: 666, discountPrice: 649.99, stock: 50, sku: "FT-P2", weight: 0.45, packOf: 2 },
    ],
  } as any)
  item = String(doc._id)
})

const single = { size: "100", sku: "FT-100" }
const pack = { size: "Pack of 2 (100ml)", sku: "FT-P2" }
const address = { name: "Fake", email: "guest@example.test", phone: "9876543210", street: "1 Test Road", city: "Mumbai", state: "MH", zipCode: "400001", country: "India" }

const askRate = async (body: object = {}) => {
  const res = await ratePOST(postJson("/api/shipping-rate", { pincode: "400001", items: [{ productId: item, quantity: 1, selectedSize: single }], cod: true, ...body }) as any)
  return { status: res.status, data: await res.json() }
}
const place = async (body: object = {}) => {
  const res = await ordersPOST(postJson("/api/orders", { items: [{ product: item, quantity: 1, selectedSize: single }], shippingAddress: address, paymentMethod: "ccavenue", ...body }))
  return { status: res.status, data: await res.json() }
}
const saved = (id: string) => Order.findById(id).lean<any>()

describe("today's rules, worked out on the server", () => {
  it("below the free delivery limit: the courier's rate, the same for COD and online, plus the COD charge", async () => {
    const online = await place({ totalAmount: 379.02 })
    expect(online.status).toBe(201)
    expect(await saved(online.data.orderId)).toMatchObject({
      totalAmount: 379.02, shippingAmount: 46.02, codCharge: 0,
      shippingBreakdown: { baseCourierRate: 84.02, smartOrderFee: 0, rateDriftBuffer: 0, courierNameQuoted: "Fake Courier" },
    })
    const cod = await place({ paymentMethod: "cod", totalAmount: 429.02 })
    expect(cod.status).toBe(201)
    expect(await saved(cod.data.orderId)).toMatchObject({ totalAmount: 429.02, shippingAmount: 46.02, codCharge: 50 })
  })

  it("asks for the saved weight and size of what is ordered", async () => {
    await place({ items: [{ product: item, quantity: 3, selectedSize: { ...single, weight: 0.001 }, weight: 0.001 }, { product: item, quantity: 1 }], totalAmount: 1 })
    expect(getShippingRate).not.toHaveBeenCalled() // over the limit: delivery is free
    await settings({ freeShippingEnabled: false })
    await place({ items: [{ product: item, quantity: 3, selectedSize: { ...single, weight: 0.001 }, weight: 0.001 }, { product: item, quantity: 1 }], totalAmount: 1 })
    const asked: any = vi.mocked(getShippingRate).mock.calls[0][0]
    expect(asked).toMatchObject({ deliveryPincode: "400001", cod: true, length: 10, breadth: 10, height: 31 })
    expect(asked.weight).toBeCloseTo(1.0)
  })

  it("a delivery amount sent with the order is not used", async () => {
    for (const shippingAmount of [0, -100, 1, "0"]) {
      const { status, data } = await place({ shippingAmount, codCharge: 0, freeDelivery: true, totalAmount: 333 })
      expect(status).toBe(409)
      expect(data.quote).toMatchObject({ freeDelivery: false, shippingAmount: 46.02, total: 379.02 })
    }
    expect(await Order.countDocuments()).toBe(0)
  })

  it("free delivery starts exactly at the limit", async () => {
    const at = async (freeShippingThreshold: number, totalAmount: number) => {
      await settings({ freeShippingThreshold })
      const { status, data } = await place({ items: [{ product: item, quantity: 1, selectedSize: pack }], totalAmount })
      expect(status).toBe(201)
      return (await saved(data.orderId)).shippingAmount
    }
    expect(await at(649.98, 649.99)).toBe(0) // over
    expect(await at(649.99, 649.99)).toBe(0) // at
    expect(await at(650, 696.01)).toBe(46.02) // one paisa under
    expect(getShippingRate).toHaveBeenCalledTimes(1)
  })

  it("a coupon doesn't take free delivery away", async () => {
    await Coupon.create({ code: "FAKE50", discountType: "percentage", discountValue: 50, maxUses: 10 } as any)
    const body = { items: [{ product: item, quantity: 2, selectedSize: single }], couponCode: "FAKE50" }
    const { status, data } = await place({ ...body, totalAmount: 333 }) // 666 less half
    expect(status).toBe(201)
    expect(await saved(data.orderId)).toMatchObject({ shippingAmount: 0, discountAmount: 333, totalAmount: 333 })
  })

  it("free delivery switched off, or with no limit set, is never free", async () => {
    for (const extra of [{ freeShippingEnabled: false }, { freeShippingThreshold: 0 }]) {
      await settings(extra)
      expect((await place({ items: [{ product: item, quantity: 4, selectedSize: single }], totalAmount: 1332 })).data.quote.shippingAmount).toBe(46.02)
    }
  })

  it("the COD charge: off, flat, a percentage with a minimum, or the courier's own", async () => {
    const cod = async (extra: object, couponCode?: string) => {
      await settings(extra)
      return (await place({ paymentMethod: "cod", couponCode, totalAmount: 0 })).data.quote.codCharge
    }
    await Coupon.create({ code: "FAKE100", discountType: "flat", discountValue: 100, maxUses: 10 } as any)
    expect(await cod({ codFeeEnabled: false })).toBe(0)
    expect(await cod({ codFeeValue: 25 })).toBe(25)
    expect(await cod({ codFeeType: "percentage", codFeeValue: 5, codFeeMin: 0 })).toBe(16.65)
    expect(await cod({ codFeeType: "percentage", codFeeValue: 5, codFeeMin: 0 }, "FAKE100")).toBe(11.65)
    expect(await cod({ codFeeType: "percentage", codFeeValue: 5, codFeeMin: 40 })).toBe(40)
    expect(await cod({ useRealTimeCodCharge: true })).toBe(38)
  })
})

describe("when there is no rate", () => {
  const failures: [string, () => void][] = [
    ["the lookup fails", () => vi.mocked(getShippingRate).mockRejectedValue(new Error("fake outage"))],
    ["the rate is zero", () => vi.mocked(getShippingRate).mockResolvedValue(quoteOf(0))],
    ["the rate is negative", () => vi.mocked(getShippingRate).mockResolvedValue(quoteOf(-5))],
    ["the rate is missing", () => vi.mocked(getShippingRate).mockResolvedValue(quoteOf(undefined))],
    ["the rate isn't a number", () => vi.mocked(getShippingRate).mockResolvedValue(quoteOf("n/a"))],
    ["the answer is empty", () => vi.mocked(getShippingRate).mockResolvedValue(undefined as any)],
  ]
  for (const [name, fail] of failures) {
    it(`${name}: a clear message, no order, and it works on the next try`, async () => {
      fail()
      const asked = await askRate()
      expect(asked.status).toBeGreaterThanOrEqual(500)
      expect(asked.data).toMatchObject({ serviceable: false, code: "DELIVERY_RATE_UNAVAILABLE", error: RATE_UNAVAILABLE })
      for (const paymentMethod of ["cod", "ccavenue"]) {
        for (const totalAmount of [333, 383, 379.02]) {
          const { status, data } = await place({ paymentMethod, totalAmount })
          expect(status).toBe(503)
          expect(data).toEqual({ error: RATE_UNAVAILABLE, code: "DELIVERY_RATE_UNAVAILABLE" })
        }
      }
      expect(await Order.countDocuments()).toBe(0)

      vi.mocked(getShippingRate).mockResolvedValue(quoteOf(46.02))
      expect((await askRate()).data.freightCharge).toBe(46.02)
      expect((await place({ totalAmount: 379.02 })).status).toBe(201)
    })
  }

  it("a lookup that never answers is given up on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const { lookUpDeliveryRate } = await import("@/lib/delivery-rate")
      vi.mocked(getShippingRate).mockReturnValue(new Promise(() => {}))
      const lookup = lookUpDeliveryRate("400001", [{ productId: item, quantity: 1 }], new Map())
      const refused = expect(lookup).rejects.toMatchObject({ code: "DELIVERY_RATE_UNAVAILABLE", message: RATE_UNAVAILABLE })
      await vi.advanceTimersByTimeAsync(15_000)
      await refused
    } finally {
      vi.useRealTimers()
    }
  })

  it("no courier for the pincode says so", async () => {
    vi.mocked(getShippingRate).mockResolvedValue({ cheapest: null, options: [] } as any)
    expect(await askRate()).toEqual({ status: 200, data: { serviceable: false, code: "NOT_SERVICEABLE", error: NOT_SERVICEABLE } })
    expect(await place({ totalAmount: 333 })).toEqual({ status: 400, data: { error: NOT_SERVICEABLE, code: "NOT_SERVICEABLE" } })
    expect(await Order.countDocuments()).toBe(0)
  })

  it("free delivery doesn't need a rate, unless the COD charge is the courier's", async () => {
    vi.mocked(getShippingRate).mockRejectedValue(new Error("fake outage"))
    const items = [{ product: item, quantity: 2, selectedSize: single }]
    expect((await place({ items, totalAmount: 666 })).status).toBe(201)
    expect((await place({ items, paymentMethod: "cod", totalAmount: 716 })).status).toBe(201)
    expect(getShippingRate).not.toHaveBeenCalled()
    await settings({ useRealTimeCodCharge: true })
    expect((await place({ items, paymentMethod: "cod", totalAmount: 666 })).status).toBe(503)
  })
})

describe("the rate the customer was shown", () => {
  it("is the one charged, even if the courier's price moved or it can't be asked again", async () => {
    const { data } = await askRate()
    expect(data).toMatchObject({ serviceable: true, freightCharge: 46.02, codCharge: 38, courierName: "Fake Courier" })
    vi.mocked(getShippingRate).mockResolvedValue(quoteOf(60))
    expect((await place({ totalAmount: 379.02, deliveryToken: data.token })).status).toBe(201)
    vi.mocked(getShippingRate).mockRejectedValue(new Error("fake outage"))
    expect((await place({ totalAmount: 379.02, deliveryToken: data.token })).status).toBe(201)
    expect(getShippingRate).toHaveBeenCalledTimes(1)
  })

  it("without it the courier is asked again, and a new rate has to be confirmed", async () => {
    vi.mocked(getShippingRate).mockResolvedValue(quoteOf(60))
    const { status, data } = await place({ totalAmount: 379.02 })
    expect(status).toBe(409)
    expect(data.quote).toMatchObject({ shippingAmount: 60, total: 393, delivery: { charge: 60 } })
    vi.mocked(getShippingRate).mockResolvedValue(quoteOf(70))
    expect((await place({ totalAmount: 393, deliveryToken: data.quote.delivery.token })).status).toBe(201)
  })

  it("only for the same pincode and the same items", async () => {
    vi.mocked(getShippingRate).mockResolvedValue(quoteOf(10))
    const { data } = await askRate()
    vi.mocked(getShippingRate).mockResolvedValue(quoteOf(90))
    await settings({ freeShippingEnabled: false })
    const others: object[] = [
      { shippingAddress: { ...address, zipCode: "744101" } },
      { items: [{ product: item, quantity: 2, selectedSize: single }] },
      { items: [{ product: item, quantity: 1, selectedSize: pack }] },
      { items: [{ product: item, quantity: 1 }] },
      { items: [{ product: item, quantity: 1, selectedSize: single }, { product: item, quantity: 1, selectedSize: pack }] },
    ]
    for (const other of others) {
      expect((await place({ ...other, totalAmount: 1, deliveryToken: data.token })).data.quote.shippingAmount).toBe(90)
    }
    expect((await place({ totalAmount: 1, deliveryToken: data.token })).data.quote.shippingAmount).toBe(10)
  })

  it("not when it was changed, is for something else, or is too old", async () => {
    const { signDeliveryRate } = await import("@/lib/delivery-rate")
    const { signData } = await import("@/lib/signed-data")
    const { data } = await askRate()
    const [body, signature] = data.token.split(".")
    const content = JSON.parse(Buffer.from(body, "base64url").toString())
    content.data.rate.charge = 1
    const changed = Buffer.from(JSON.stringify(content)).toString("base64url")
    const tokens: unknown[] = [
      `${changed}.${signature}`, `${changed}.`, changed, `${body}.${signature}.x`, signData("something-else", content.data, 60_000), "", 1, {}, null, ["a.b"],
    ]
    vi.mocked(getShippingRate).mockResolvedValue(quoteOf(90))
    for (const deliveryToken of tokens) {
      expect((await place({ totalAmount: 1, deliveryToken })).data.quote.shippingAmount).toBe(90)
    }

    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now - 31 * 60 * 1000)
    const old = signDeliveryRate("400001", [{ productId: item, size: "100", quantity: 1 }], content.data.rate)
    clock.mockRestore()
    expect((await place({ totalAmount: 1, deliveryToken: old })).data.quote.shippingAmount).toBe(90)
  })

  it("the rate route checks its input", async () => {
    const line = { productId: item, quantity: 1 }
    for (const body of [{ pincode: "4000" }, { pincode: null }, { items: [] }, { items: "x" }, { items: [{ ...line, quantity: -1 }] }, { items: [{ ...line, quantity: 0.1 }] }, { items: [{ ...line, quantity: 1e9 }] }, { items: [{ productId: "x", quantity: 1 }] }, { items: Array(51).fill(line) }]) {
      expect([body, (await askRate(body)).status]).toEqual([body, 400])
    }
    expect(getShippingRate).not.toHaveBeenCalled()
  })
})

// The sums the checkout page did before they were shared with the server
function totalShownBefore(s: any, method: string, itemsTotal: number, discount: number, freight: number, courierCod: number) {
  const subtotal = Math.max(0, itemsTotal - discount)
  const free = !!s?.freeShippingEnabled && (s?.freeShippingThreshold ?? 0) > 0 && itemsTotal >= s.freeShippingThreshold
  const cod = (() => {
    if (method !== "cod" || !s?.codFeeEnabled) return 0
    if (s.useRealTimeCodCharge) return courierCod
    if (s.codFeeType === "percentage") return Math.max(subtotal * ((s.codFeeValue ?? 0) / 100), s.codFeeMin ?? 0)
    return s.codFeeValue ?? 0
  })()
  return subtotal + (free ? 0 : freight) + cod
}

describe("customers see the same totals as before", () => {
  it("in every combination of settings, amounts and payment method", () => {
    let compared = 0
    const settingsList: any[] = [null, {}]
    for (const freeShippingEnabled of [true, false])
      for (const freeShippingThreshold of [0, 650])
        for (const fee of [{}, { codFeeEnabled: true, codFeeValue: 50 }, { codFeeEnabled: true, codFeeType: "percentage", codFeeValue: 3.5, codFeeMin: 20 }, { codFeeEnabled: true, useRealTimeCodCharge: true }])
          settingsList.push({ freeShippingEnabled, freeShippingThreshold, ...fee })
    for (const s of settingsList)
      for (const method of ["cod", "ccavenue", "razorpay"])
        for (const itemsTotal of [149, 261, 333, 599.4, 649.99, 650, 666, 1645.8])
          for (const discount of [0, 33.3, 5000])
            for (const freight of [41.3, 46.02]) {
              const after = Math.max(0, itemsTotal - discount)
              const now = roundMoney(after + (isDeliveryFree(s, itemsTotal) ? 0 : freight) + codChargeFor(s, method, after, 38))
              expect(now.toFixed(2)).toBe(roundMoney(totalShownBefore(s, method, itemsTotal, discount, freight, 38)).toFixed(2))
              compared++
            }
    expect(compared).toBe(18 * 3 * 8 * 3 * 2)
  })

  it("and the same payment methods", () => {
    expect(offeredPaymentMethods(null)).toEqual(["ccavenue", "cod"])
    expect(offeredPaymentMethods({ enableCOD: true, enableCCAvenue: true })).toEqual(["ccavenue", "cod"])
    expect(offeredPaymentMethods({ enableCOD: true, enableCCAvenue: true, enableRazorpay: true })).toEqual(["ccavenue", "razorpay", "cod"])
    expect(offeredPaymentMethods({ enableCOD: true })).toEqual(["cod"])
    expect(offeredPaymentMethods({ enableCOD: false, enableCCAvenue: false })).toEqual(["ccavenue"])
  })

  it("reading the settings never writes them", async () => {
    await PaymentSettings.deleteMany({})
    expect((await place({ totalAmount: 379.02 })).status).toBe(201)
    expect(await PaymentSettings.countDocuments()).toBe(0)
  })
})
