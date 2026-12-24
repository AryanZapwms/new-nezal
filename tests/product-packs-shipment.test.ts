// The shipment sent to Shiprocket's logistics API names the size or pack and
// uses its own SKU, weight and box, so the warehouse can tell a "Pack of 2"
// or "3+1" from a single. Products without sizes are sent as before.
// Fake data, in-memory database; Shiprocket's API is stubbed.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest"
import mongoose from "mongoose"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { prepareSizesForSave } from "@/lib/product-packs"
import { createShiprocketOrderForOrder } from "@/lib/shiprocket"
import { connectTestDb, disconnectTestDb } from "./setup-db"

let adhocBodies: any[]

beforeAll(async () => {
  await connectTestDb()
})

afterAll(async () => {
  await disconnectTestDb()
})

beforeEach(async () => {
  await Promise.all([Order.deleteMany({}), Product.deleteMany({})])
  vi.spyOn(console, "log").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
  adhocBodies = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/auth/login")) return new Response(JSON.stringify({ token: "fake-token" }), { status: 200 })
      if (String(url).endsWith("/orders/create/adhoc")) {
        adhocBodies.push(JSON.parse(String(init?.body)))
        return new Response(JSON.stringify({ order_id: 111, shipment_id: 222, status: "NEW" }), { status: 200 })
      }
      return new Response("{}", { status: 404 })
    })
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function makeProducts() {
  const sizes = prepareSizesForSave(
    [
      { size: "300ml", unit: "ml", quantity: 300, price: 300, stock: 50, sku: "FAKE-FW-300", weight: 0.35, length: 6, breadth: 6, height: 18 },
      { size: "3+1 (100g x 4)", unit: "g", quantity: 400, price: 596, discountPrice: 447, stock: 20, sku: "FAKE-FW-3P1" },
      {
        packOf: 2,
        packBaseIndex: 0,
        packPricing: "percent",
        packPercentOff: 10,
        stock: 10,
        sku: "FAKE-FW-300-P2",
        weight: 0.72,
        length: 20,
        breadth: 12,
        height: 9,
      },
    ],
    []
  )
  if (!sizes.ok) throw new Error(sizes.error)
  const withSizes = await Product.create({
    numericId: 501,
    name: "Fake Neem Face Wash",
    slug: "fake-neem-face-wash",
    price: 300,
    company: new mongoose.Types.ObjectId(),
    sku: "FAKE-FW",
    weight: 0.3,
    length: 10,
    breadth: 10,
    height: 10,
    sizes: sizes.sizes,
  })
  const noSizes = await Product.create({
    numericId: 502,
    name: "Fake Aloe Gel",
    slug: "fake-aloe-gel",
    price: 200,
    company: new mongoose.Types.ObjectId(),
    sku: "FAKE-AG",
    stock: 10,
    weight: 0.25,
  })
  return { withSizes, noSizes }
}

async function insertPrepaidOrder(items: unknown[]) {
  const { insertedId } = await Order.collection.insertOne({
    orderNumber: `ORD-FAKE-${Math.random().toString(36).slice(2)}`,
    items,
    totalAmount: 0,
    shippingAmount: 0,
    codCharge: 0,
    discountAmount: 0,
    paymentMethod: "shiprocket_checkout",
    shiprocketPaymentType: "prepaid",
    paymentStatus: "completed",
    orderStatus: "processing",
    guestEmail: "fake.customer@example.test",
    shippingAddress: { name: "Fake Customer", phone: "9876543210", address: "1 Test Road", city: "Mumbai", state: "MH", pincode: "400001", country: "India" },
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  return insertedId.toString()
}

describe("shipment lines for sizes and packs", () => {
  it("names the pack and uses its own SKU, weight and box", async () => {
    const { withSizes } = await makeProducts()
    const id = await insertPrepaidOrder([
      { product: withSizes._id, quantity: 2, price: 540, selectedSize: { size: "Pack of 2 (300ml)", unit: "ml", quantity: 600, price: 600, discountPrice: 540 } },
    ])
    const result = await createShiprocketOrderForOrder(id)
    expect(result?.shiprocketOrderId).toBe(111)

    const body = adhocBodies[0]
    expect(body.order_items).toEqual([
      expect.objectContaining({ name: "Fake Neem Face Wash - Pack of 2 (300ml)", sku: "FAKE-FW-300-P2", units: 2, selling_price: 540 }),
    ])
    // The pack's own weight and box (not the single's 0.35kg, or the product's 0.3kg 10x10x10)
    expect(body.weight).toBe(1.44)
    expect(body.length).toBe(20)
    expect(body.breadth).toBe(12)
    expect(body.height).toBe(18) // two boxes of 9cm stacked
    expect(body.sub_total).toBe(1080)
  })

  it("names the existing 3+1 size and the single size with their own SKUs; a product without sizes is unchanged", async () => {
    const { withSizes, noSizes } = await makeProducts()
    const id = await insertPrepaidOrder([
      { product: withSizes._id, quantity: 1, price: 447, selectedSize: { size: "3+1 (100g x 4)", unit: "g", quantity: 400, price: 596, discountPrice: 447 } },
      { product: withSizes._id, quantity: 1, price: 300, selectedSize: { size: "300ml", unit: "ml", quantity: 300, price: 300 } },
      { product: noSizes._id, quantity: 1, price: 200 },
    ])
    await createShiprocketOrderForOrder(id)
    expect(adhocBodies[0].order_items.map((i: any) => [i.name, i.sku, i.units, i.selling_price])).toEqual([
      ["Fake Neem Face Wash - 3+1 (100g x 4)", "FAKE-FW-3P1", 1, 447],
      ["Fake Neem Face Wash - 300ml", "FAKE-FW-300", 1, 300],
      ["Fake Aloe Gel", "FAKE-AG", 1, 200],
    ])
    // 3+1 has no own weight: falls back to the product's 0.3kg, as before
    expect(adhocBodies[0].weight).toBe(0.9)
  })

  it("falls back to the product SKU for a size without its own SKU", async () => {
    const { withSizes } = await makeProducts()
    await Product.updateOne({ _id: withSizes._id }, { $unset: { "sizes.0.sku": "" } })
    const id = await insertPrepaidOrder([
      { product: withSizes._id, quantity: 1, price: 300, selectedSize: { size: "300ml", unit: "ml", quantity: 300, price: 300 } },
    ])
    await createShiprocketOrderForOrder(id)
    expect(adhocBodies[0].order_items[0]).toMatchObject({ name: "Fake Neem Face Wash - 300ml", sku: "FAKE-FW" })
  })
})
