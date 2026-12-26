// The total of a COD or CCAvenue order (POST /api/orders): worked out on the
// server, and only ordered when it is the total the customer saw.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import mongoose from "mongoose"
import { Cart } from "@/lib/models/cart"
import { Coupon } from "@/lib/models/coupon"
import { FlashSale } from "@/lib/models/flashsale"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { MAX_ITEM_QUANTITY, MAX_ORDER_LINES } from "@/lib/checkout-items"
import { postJson, useFreeDelivery } from "./checkout-helpers"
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

import { autoCreateShiprocketOrder, getShippingRate } from "@/lib/shiprocket"

let ordersPOST: typeof import("@/app/api/orders/route").POST

const single = { size: "100", unit: "ml", quantity: 100, price: 333, stock: 200, sku: "FT-100" }
const pack = { size: "Pack of 2 (100ml)", unit: "ml", quantity: 200, price: 666, discountPrice: 599.4, stock: 5, sku: "FT-100-P2", packOf: 2 }
const hidden = { size: "Pack of 3 (100ml)", unit: "ml", quantity: 300, price: 999, discountPrice: 849, stock: 5, sku: "FT-100-P3", packOf: 3, hidden: true }

let sized: string, plain: string, off: string

beforeAll(async () => {
  await connectTestDb()
  await Promise.all([Order.init(), Cart.init()])
  ;({ POST: ordersPOST } = await import("@/app/api/orders/route"))
})
afterAll(disconnectTestDb)

beforeEach(async () => {
  await Promise.all([Cart, Coupon, FlashSale, Order, Product].map((m: any) => m.deleteMany({})))
  await useFreeDelivery()
  vi.mocked(getShippingRate).mockReset()
  vi.mocked(autoCreateShiprocketOrder).mockClear()
  const company = new mongoose.Types.ObjectId()
  const [a, b, c] = await Product.create([
    { name: "Fake Tonic", slug: "fake-tonic", price: 333, sku: "FT", stock: 200, company, gstPercent: 18, sizes: [single, pack, hidden] },
    { name: "Fake Soap", slug: "fake-soap", price: 149, sku: "FS", stock: 100, company },
    { name: "Fake Old", slug: "fake-old", price: 100, sku: "FO", stock: 100, company, isActive: false },
  ] as any)
  ;[sized, plain, off] = [a, b, c].map((p: any) => String(p._id))
})

const line = (product: string, quantity: unknown = 1, size?: any) => ({
  product,
  quantity,
  ...(size && { selectedSize: { size: size.size, sku: size.sku } }),
})
const address = { name: "Fake", email: "guest@example.test", phone: "9876543210", street: "1 Test Road", city: "Mumbai", state: "MH", zipCode: "400001", country: "India" }
const place = async (body: object) => {
  const res = await ordersPOST(postJson("/api/orders", { shippingAddress: address, paymentMethod: "cod", ...body }))
  return { status: res.status, data: await res.json() }
}
const saved = (id: string) => Order.findById(id).lean<any>()
const nothingOrdered = async () => {
  expect(await Order.countDocuments()).toBe(0)
  expect(await Cart.countDocuments()).toBe(0)
  expect(autoCreateShiprocketOrder).not.toHaveBeenCalled()
}

describe("the total has to be the one the customer saw", () => {
  for (const paymentMethod of ["cod", "ccavenue"]) {
    it(`${paymentMethod}: any other total gets the right one back and orders nothing`, async () => {
      const items = [line(sized, 2, single)] // 666
      for (const totalAmount of [1, 0, -666, 665.99, 666.01, 6660, "666", null, undefined]) {
        const { status, data } = await place({ items, paymentMethod, totalAmount })
        expect([totalAmount, status, data.code, data.quote?.total]).toEqual([totalAmount, 409, "TOTAL_CHANGED", 666])
      }
      await nothingOrdered()

      const { status, data } = await place({ items, paymentMethod, totalAmount: 666 })
      expect(status).toBe(201)
      expect(await saved(data.orderId)).toMatchObject({ totalAmount: 666, shippingAmount: 0, codCharge: 0, discountAmount: 0, paymentMethod })
    })
  }

  it("prices, discount, delivery, COD charge and GST sent with the order are not used", async () => {
    await Coupon.create({ code: "SAVE10", discountType: "percentage", discountValue: 10, maxUses: 100 })
    const { status, data } = await place({
      items: [{ ...line(sized, 1, single), price: 1, name: "x", selectedSize: { ...single, price: 1, discountPrice: 1 } }],
      totalAmount: 333,
      discountAmount: 300,
      shippingAmount: 77,
      codCharge: -50,
      totalGstAmount: 0,
      paymentStatus: "completed",
      shippingBreakdown: { baseCourierRate: 9 },
    })
    expect(status).toBe(201)
    const order = await saved(data.orderId)
    expect(order).toMatchObject({
      totalAmount: 333, discountAmount: 0, couponCode: null, shippingAmount: 0, codCharge: 0,
      totalTaxableValue: 282.2, totalGstAmount: 50.8, paymentStatus: "pending", orderStatus: "pending",
    })
    expect(order.items[0]).toMatchObject({ price: 333, selectedSize: { size: "100", price: 333 } })
    expect(order.items[0].selectedSize.discountPrice).toBeUndefined()
    expect(order.shippingBreakdown.baseCourierRate).toBe(0)
  })

  it("the quote says what each part costs", async () => {
    const { data } = await place({ items: [line(sized, 2, pack), line(plain, 3)], totalAmount: 0 })
    expect(data.quote).toMatchObject({
      items: [
        { name: "Fake Tonic", size: "Pack of 2 (100ml)", quantity: 2, price: 599.4 },
        { name: "Fake Soap", size: null, quantity: 3, price: 149 },
      ],
      itemsTotal: 1645.8, discountAmount: 0, couponCode: null, couponError: null, freeDelivery: true, shippingAmount: 0, codCharge: 0, total: 1645.8,
    })
    expect(data.error).toContain("₹1645.80")
  })
})

describe("quantities", () => {
  const bad: unknown[] = [0, -1, -5, 0.5, 1.5, 2.0001, "2", "abc", null, undefined, true, [2], {}, 1e9, 1e21, MAX_ITEM_QUANTITY + 1]
  it("only whole numbers from 1 to the limit are accepted", async () => {
    for (const quantity of bad) {
      for (const totalAmount of [333, 0, -333]) {
        const { status, data } = await place({ items: [{ ...line(sized, 1, single), quantity }], totalAmount })
        expect([quantity, status]).toEqual([quantity, 400])
        expect(data.error).toBe(`Please choose a quantity from 1 to ${MAX_ITEM_QUANTITY} for Fake Tonic (100ml).`)
      }
    }
    await nothingOrdered()
  })

  it("one bad line refuses the whole order", async () => {
    for (const quantity of [-1, -0.5]) {
      const { status } = await place({ items: [line(sized, 3, single), line(plain, quantity)], totalAmount: 999 + 149 * quantity })
      expect(status).toBe(400)
    }
    await nothingOrdered()
  })

  it("the limit itself is fine, and the same size on two lines counts together", async () => {
    expect((await place({ items: [line(sized, MAX_ITEM_QUANTITY, single)], totalAmount: 333 * MAX_ITEM_QUANTITY })).status).toBe(201)
    const split = [line(sized, 30, single), line(sized, 21, single)]
    expect((await place({ items: split, totalAmount: 333 * 51 })).status).toBe(400)
  })

  it("no more than the stock, across lines too", async () => {
    for (const items of [[line(sized, 6, pack)], [line(sized, 3, pack), line(sized, 3, pack)]]) {
      const { status, data } = await place({ items, totalAmount: 3596.4 })
      expect(status).toBe(400)
      expect(data.error).toBe("Insufficient stock for Fake Tonic")
    }
    await nothingOrdered()
  })

  it("the number of lines is limited, and an empty or missing list is refused", async () => {
    const many = Array.from({ length: MAX_ORDER_LINES + 1 }, () => line(plain))
    for (const items of [many, [], undefined, null, "x", {}]) {
      expect((await place({ items, totalAmount: 149 })).status).toBe(400)
    }
    await nothingOrdered()
  })
})

describe("items that can't be ordered", () => {
  it("hidden sizes, sizes that don't exist, inactive and unknown products", async () => {
    const cases: [object, RegExp][] = [
      [line(sized, 1, hidden), /"Pack of 3 \(100ml\)" is no longer available/],
      [line(sized, 1, { size: "500", sku: "FT-500" }), /"500" is no longer available/],
      [line(sized, 1, { size: "100", sku: "SOMETHING-ELSE" }), /"100" is no longer available/],
      [line(plain, 1, { size: "100" }), /"100" is no longer available/],
      [line(off), /Fake Old is no longer available/],
      [line(String(new mongoose.Types.ObjectId())), /no longer available/],
      [line("not-an-id"), /no longer available/],
      [{ quantity: 1 }, /no longer available/],
      [{ product: { $ne: null }, quantity: 1 }, /no longer available/],
    ]
    for (const [item, message] of cases) {
      const { status, data } = await place({ items: [item], totalAmount: 333 })
      expect([item, status]).toEqual([item, 400])
      expect(data.error).toMatch(message)
    }
    await nothingOrdered()
  })
})

describe("packs and sales", () => {
  it("a pack costs its own price", async () => {
    const { status, data } = await place({ items: [line(sized, 2, pack)], totalAmount: 1198.8 })
    expect(status).toBe(201)
    expect((await saved(data.orderId)).items[0]).toMatchObject({ price: 599.4, quantity: 2, selectedSize: { size: "Pack of 2 (100ml)", price: 666, discountPrice: 599.4 } })
    // The single size's price doesn't buy the pack
    expect((await place({ items: [line(sized, 2, pack)], totalAmount: 666 })).status).toBe(409)
  })

  const sale = (startsInMs: number, endsInMs: number, products: string[]) =>
    FlashSale.create({ name: "Fake Sale", discountPercent: 50, startsAt: new Date(Date.now() + startsInMs), endsAt: new Date(Date.now() + endsInMs), products, isActive: true } as any)
  const HOUR = 3600_000

  it("a flash sale price is charged while the sale runs, and not before or after", async () => {
    const items = [line(sized, 1, single)]
    await sale(-HOUR, HOUR, [sized])
    const { status, data } = await place({ items, totalAmount: 167 })
    expect(status).toBe(201)
    expect((await saved(data.orderId)).items[0]).toMatchObject({ price: 167, selectedSize: { price: 333, discountPrice: 167 } })

    for (const [from, to] of [[-2 * HOUR, -HOUR], [HOUR, 2 * HOUR]]) {
      await FlashSale.deleteMany({})
      await sale(from, to, [sized])
      // The page still showed the sale price: confirm the full one first
      const late = await place({ items, totalAmount: 167 })
      expect(late.status).toBe(409)
      expect(late.data.quote.total).toBe(333)
      expect((await place({ items, totalAmount: 333 })).status).toBe(201)
    }
  })

  it("a sale that starts while the page is open is confirmed at the lower total", async () => {
    await sale(-1000, HOUR, [plain])
    const { status, data } = await place({ items: [line(plain, 2)], totalAmount: 298 })
    expect(status).toBe(409)
    expect(data.quote.total).toBe(150) // 2 × ₹75, sale prices are in whole rupees
  })
})

describe("coupons", () => {
  let items: object[]
  beforeEach(() => { items = [line(sized, 2, single)] }) // 666
  const coupon = (extra: object) => Coupon.create({ code: "FAKE20", discountType: "percentage", discountValue: 20, maxUses: 100, ...extra } as any)
  const used = async () => (await Coupon.findOne({ code: "FAKE20" }))!.usedCount

  it("a valid coupon's discount is worked out here", async () => {
    await coupon({})
    expect((await place({ items, couponCode: "FAKE20", totalAmount: 1 })).data.quote).toMatchObject({ discountAmount: 133, total: 533 })
    expect(await used()).toBe(0)
    const { status, data } = await place({ items, couponCode: " fake20 ", totalAmount: 533 })
    expect(status).toBe(201)
    expect(await saved(data.orderId)).toMatchObject({ couponCode: "FAKE20", discountAmount: 133, totalAmount: 533 })
    expect(await used()).toBe(1)
  })

  const refused: [string, object, string?][] = [
    ["expired", { expiresAt: new Date(Date.now() - 1000) }],
    ["used up", { maxUses: 1, usedCount: 1 }],
    ["switched off", { isActive: false }],
    ["below its minimum order", { minOrderValue: 667 }],
    ["unknown", {}, "NOSUCH"],
  ]
  for (const [name, extra, code = "FAKE20"] of refused) {
    it(`${name}: says why and shows the total without it`, async () => {
      await coupon(extra)
      for (const totalAmount of [533, 666]) {
        const { status, data } = await place({ items, couponCode: code, totalAmount })
        expect(status).toBe(400)
        expect(data.code).toBe("COUPON_NOT_VALID")
        expect(data.error).toBeTruthy()
        expect(data.quote).toMatchObject({ couponError: data.error, couponCode: null, discountAmount: 0, total: 666 })
      }
      await nothingOrdered()
      // Confirmed without the coupon
      const ok = await place({ items, totalAmount: 666 })
      expect(ok.status).toBe(201)
      expect(await saved(ok.data.orderId)).toMatchObject({ couponCode: null, discountAmount: 0, totalAmount: 666 })
    })
  }

  it("a single-use coupon can't be used for a second order", async () => {
    await coupon({ maxUses: 1 })
    expect((await place({ items, couponCode: "FAKE20", totalAmount: 533 })).status).toBe(201)
    const again = await place({ items, couponCode: "FAKE20", totalAmount: 533 })
    expect(again.status).toBe(400)
    expect(again.data.quote.total).toBe(666)
    expect(await Order.countDocuments()).toBe(1)
    expect(await used()).toBe(1)
  })

  it("two COD orders at once for its last use: one order, and the other is shown its total", async () => {
    await coupon({ maxUses: 1 })
    const results = await Promise.all([1, 2].map(() => place({ items, couponCode: "FAKE20", totalAmount: 533 })))
    const lost = results.find((r) => r.status !== 201)!
    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    expect(lost.data).toMatchObject({ code: "COUPON_NOT_VALID", quote: { couponCode: null, total: 666 } })
    expect(await Order.countDocuments()).toBe(1)
    expect(await used()).toBe(1)
  })

  it("a fixed discount is never more than the items", async () => {
    await coupon({ discountType: "flat", discountValue: 5000 })
    expect((await place({ items, couponCode: "FAKE20", totalAmount: -4334 })).data.quote).toMatchObject({ discountAmount: 666, total: 0 })
  })
})

describe("payment methods", () => {
  let items: object[]
  beforeEach(() => { items = [line(plain)] })
  it("only COD and CCAvenue order here, and only while they are switched on", async () => {
    for (const paymentMethod of ["razorpay", "shiprocket_checkout", "free", 1, {}]) {
      expect((await place({ items, paymentMethod, totalAmount: 149 })).status).toBe(400)
    }
    await useFreeDelivery({ enableCOD: false })
    expect((await place({ items, paymentMethod: "cod", totalAmount: 149 })).status).toBe(400)
    await nothingOrdered()
    expect((await place({ items, paymentMethod: "ccavenue", totalAmount: 149 })).status).toBe(201)
    await useFreeDelivery({ enableCCAvenue: false })
    expect((await place({ items, paymentMethod: "ccavenue", totalAmount: 149 })).status).toBe(400)
  })

  it("needs a 6-digit pincode", async () => {
    for (const zipCode of ["", "4000", "4000011", "abcdef", undefined, null, { $gt: "" }]) {
      const { status, data } = await place({ items, totalAmount: 149, shippingAddress: { ...address, zipCode } })
      expect([zipCode, status]).toEqual([zipCode, 400])
      expect(data.error).toMatch(/pincode/)
    }
    await nothingOrdered()
  })
})
