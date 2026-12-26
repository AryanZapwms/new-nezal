// Packs (lib/product-packs.ts): extra sizes at the end of sizes[], priced from
// a single "base" size. Pinned here:
//   - the save rules (names, prices, % rounding, base price changes, limits)
//   - saved sizes can't be deleted or reordered, so Shiprocket ids never move
//   - admin-only saves
//   - one pack price everywhere: pricing, cart, our order route, Shiprocket
//     catalogue, order webhook, emails and the saved order, during and after a
//     flash sale
//   - a pack's own stock goes down through the Shiprocket webhook
//   - hidden sizes can't be bought anywhere, even from an old cart
//   - existing products and 3+1 sizes keep their price and Shiprocket id
// Throwaway in-memory database and fake products only; nothing is sent.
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

import { getServerSession } from "next-auth"
import { useFreeDelivery } from "./checkout-helpers"
import { sendEmail } from "@/lib/email"
import { Product } from "@/lib/models/product"
import { Order } from "@/lib/models/order"
import { Cart } from "@/lib/models/cart"
import { User } from "@/lib/models/user"
import { FlashSale } from "@/lib/models/flashsale"
import { getActiveFlashSaleMap } from "@/lib/flashSale"
import { resolveCurrentPrice } from "@/lib/pricing"
import { mapProductToShiprocket } from "@/lib/shiprocket-mapper"
import { repriceCartItems, payablePrice } from "@/lib/cart-live-prices"
import { getSerializedCartForIdentity } from "@/lib/cart-server"
import { upsertShiprocketCheckoutOrder } from "@/lib/shiprocket-checkout-order"
import { notifyProductWebhook } from "@/lib/shiprocket-webhooks"
import {
  buildPackOptions,
  prepareSizesForSave,
  removeUnsavedSize,
  shopperSizes,
  defaultPackWeight,
  type SizeLike,
} from "@/lib/product-packs"

let productsPOST: typeof import("@/app/api/products/route").POST
let productPUT: typeof import("@/app/api/products/[id]/route").PUT
let ordersPOST: typeof import("@/app/api/orders/route").POST
let initiatePOST: typeof import("@/app/api/shiprocket/initiate-checkout/route").POST
let razorpayCreatePOST: typeof import("@/app/api/razorpay/create-order/route").POST

beforeAll(async () => {
  await connectTestDb()
  await useFreeDelivery()
  await Order.init()
  ;({ POST: productsPOST } = await import("@/app/api/products/route"))
  ;({ PUT: productPUT } = await import("@/app/api/products/[id]/route"))
  ;({ POST: ordersPOST } = await import("@/app/api/orders/route"))
  ;({ POST: initiatePOST } = await import("@/app/api/shiprocket/initiate-checkout/route"))
  ;({ POST: razorpayCreatePOST } = await import("@/app/api/razorpay/create-order/route"))
})

afterAll(async () => {
  await disconnectTestDb()
})

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  await Promise.all([
    Product.deleteMany({}),
    Order.deleteMany({}),
    Cart.deleteMany({}),
    User.deleteMany({}),
    FlashSale.deleteMany({}),
  ])
  // Admin routes look the caller up in the database
  await User.create({ email: "admin@fake.test", name: "Admin", role: "admin" })
  vi.mocked(getServerSession).mockReset()
  vi.mocked(getServerSession).mockResolvedValue(null)
  vi.mocked(sendEmail).mockClear()
  vi.mocked(notifyProductWebhook).mockClear()
  razorpayOrdersFetch.mockReset()
  razorpayOrdersCreate.mockReset()
  process.env.SHIPROCKET_CHECKOUT_API_KEY = "fake-checkout-key"
  process.env.SHIPROCKET_CHECKOUT_API_SECRET = "fake-checkout-secret"
  // Nothing leaves the test: every outside call is answered here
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

// ── Fake data ──────────────────────────────────────────────────────────────

const NUMERIC_ID = 501
const COMPANY = new mongoose.Types.ObjectId()

const single300 = { size: "300ml", unit: "ml", quantity: 300, price: 300, stock: 50, sku: "FAKE-FW-300", weight: 0.35 }
const threePlusOne = { size: "3+1 (100g x 4)", unit: "g", quantity: 400, price: 596, discountPrice: 447, stock: 20, sku: "FAKE-FW-3P1" }
const pack2Input = {
  packOf: 2,
  packBaseIndex: 0,
  packPricing: "percent",
  packPercentOff: 10,
  packLabel: "Best value",
  packOffer: "Free cotton pouch",
  stock: 10,
  sku: "FAKE-FW-300-P2",
  weight: 0.7,
  length: 20,
  breadth: 12,
  height: 8,
}
const pack3HiddenInput = {
  packOf: 3,
  packBaseIndex: 0,
  packPricing: "price",
  discountPrice: 765,
  stock: 5,
  sku: "FAKE-FW-300-P3",
  weight: 1.05,
  hidden: true,
}

function prepared(sizes: unknown[], existing: SizeLike[] = []) {
  const result = prepareSizesForSave(sizes, existing)
  if (!result.ok) throw new Error(result.error)
  return result.sizes
}

async function makeProduct(extra: Record<string, unknown> = {}) {
  return Product.create({
    numericId: NUMERIC_ID,
    name: "Fake Neem Face Wash",
    slug: "fake-neem-face-wash",
    price: 300,
    company: COMPANY,
    sku: "FAKE-FW",
    stock: 0,
    weight: 0.35,
    gstPercent: 18,
    sizes: prepared([single300, threePlusOne, pack2Input, pack3HiddenInput]),
    ...extra,
  })
}

async function startFlashSale(productId: unknown, discountPercent = 30) {
  return FlashSale.create({
    name: "Fake flash sale",
    discountPercent,
    startsAt: new Date(Date.now() - 60_000),
    endsAt: new Date(Date.now() + 60 * 60_000),
    products: [productId],
    isActive: true,
  })
}

const asAdmin = () => vi.mocked(getServerSession).mockResolvedValue({ user: { role: "admin", email: "admin@fake.test" } } as any)
const asCustomer = () => vi.mocked(getServerSession).mockResolvedValue({ user: { role: "user", email: "customer@fake.test" } } as any)

function jsonRequest(url: string, method: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

function putProduct(id: string, body: unknown) {
  return productPUT(jsonRequest(`/api/products/${id}`, "PUT", body) as any, { params: Promise.resolve({ id }) })
}

/** The sizes as the admin edit form sends them back: what GET returned, _ids as strings */
async function sizesAsForm(id: unknown) {
  const p: any = await Product.findById(id).lean()
  return JSON.parse(JSON.stringify(p.sizes))
}

function editBody(sizes: unknown[]) {
  return { name: "Fake Neem Face Wash", slug: "fake-neem-face-wash", price: 300, company: COMPANY.toString(), sku: "FAKE-FW", stock: 0, sizes }
}

function shippingAddress() {
  return {
    name: "Fake Customer",
    email: "fake.customer@example.test",
    phone: "9876543210",
    street: "1 Test Road",
    city: "Mumbai",
    state: "MH",
    zipCode: "400001",
    country: "India",
  }
}

const sizeRef = (s: any) => ({ size: s.size, unit: s.unit, quantity: s.quantity, price: s.price, discountPrice: s.discountPrice, sku: s.sku })

function webhookPayload(orderId: string, items: { variant_id: number; quantity: number }[], total: number) {
  return {
    order_id: orderId,
    fastrr_order_id: Math.floor(Math.random() * 1e9),
    payment_status: "SUCCESS",
    payment_type: "PREPAID",
    email: "fake.customer@example.test",
    total_amount_payable: total,
    shipping_charges: 0,
    cod_charges: 0,
    total_discount: 0,
    cart_data: { items },
    shipping_address: { first_name: "Fake", last_name: "Customer", phone: "9876543210", line1: "1 Test Road", city: "Mumbai", state: "MH", pincode: "400001", country: "India" },
  }
}

// ── Save rules ─────────────────────────────────────────────────────────────

describe("prepareSizesForSave: building a pack", () => {
  it("names the pack, sets its full price and rounds the % off price to the rupee", () => {
    const [, , pack] = prepared([single300, threePlusOne, pack2Input])
    expect(pack).toMatchObject({
      size: "Pack of 2 (300ml)",
      unit: "ml",
      quantity: 600,
      price: 600,
      discountPrice: 540,
      packOf: 2,
      packBaseIndex: 0,
      packLabel: "Best value",
      packOffer: "Free cotton pouch",
      sku: "FAKE-FW-300-P2",
      weight: 0.7,
      hidden: false,
    })
    const [, odd] = prepared([
      { ...single300, price: 199 },
      { ...pack2Input, packOf: 3, packPercentOff: 12.5 },
    ])
    // 3 x 199 = 597; 12.5% off = 522.375 -> 522
    expect(odd).toMatchObject({ price: 597, discountPrice: 522 })
  })

  it("keeps a final-price pack's price and stores it as the pack's discount price", () => {
    const [, pack] = prepared([single300, pack3HiddenInput])
    expect(pack).toMatchObject({ size: "Pack of 3 (300ml)", price: 900, discountPrice: 765, packPricing: "price", hidden: true })
  })

  it("re-prices % off packs when the base price changes, and refuses final-price packs no longer below full price", () => {
    const saved = prepared([single300, pack2Input, { ...pack3HiddenInput, discountPrice: 800 }])
    const raised = prepared([{ ...saved[0], price: 320 }, saved[1], saved[2]], saved)
    expect(raised[1]).toMatchObject({ price: 640, discountPrice: 576 })
    expect(raised[2]).toMatchObject({ price: 960, discountPrice: 800 })

    const lowered = prepareSizesForSave([{ ...saved[0], price: 260 }, saved[1], saved[2]], saved)
    expect(lowered).toEqual({ ok: false, error: expect.stringContaining("₹800 must be below the full price ₹780") })
  })

  it("refuses bad pack data", () => {
    const bad = (pack: Record<string, unknown>, sizes: unknown[] = [single300]) =>
      prepareSizesForSave([...sizes, { ...pack2Input, ...pack }], [])
    expect(bad({ packOf: 1 })).toMatchObject({ ok: false })
    expect(bad({ packOf: 11 })).toMatchObject({ ok: false })
    expect(bad({ packOf: 2.5 })).toMatchObject({ ok: false })
    expect(bad({ packPercentOff: 0 })).toMatchObject({ ok: false })
    expect(bad({ packPercentOff: 95 })).toMatchObject({ ok: false })
    expect(bad({ packPricing: "price", discountPrice: 600 })).toMatchObject({ ok: false }) // not below 2 x 300
    expect(bad({ packPricing: undefined })).toMatchObject({ ok: false })
    expect(bad({ packLabel: "x".repeat(21) })).toMatchObject({ ok: false, error: expect.stringContaining("20 characters") })
    expect(bad({ packOffer: "x".repeat(41) })).toMatchObject({ ok: false, error: expect.stringContaining("40 characters") })
    expect(bad({ sku: " " })).toMatchObject({ ok: false, error: expect.stringContaining("SKU") })
    expect(bad({ weight: undefined })).toMatchObject({ ok: false, error: expect.stringContaining("weight") })
    expect(bad({ stock: -1 })).toMatchObject({ ok: false })
    // Labels at the limit are fine
    expect(bad({ packLabel: "x".repeat(20), packOffer: "y".repeat(40) })).toMatchObject({ ok: true })
  })

  it("needs a single size first, so a pack never takes the no-size Shiprocket id", () => {
    expect(prepareSizesForSave([{ ...pack2Input, packBaseIndex: 0 }], [])).toMatchObject({ ok: false })
    // base must come before the pack and must not be a pack itself
    expect(prepareSizesForSave([single300, { ...pack2Input, packBaseIndex: 1 }], [])).toMatchObject({ ok: false })
    expect(prepareSizesForSave([single300, pack2Input, { ...pack2Input, packBaseIndex: 1, sku: "X" }], [])).toMatchObject({ ok: false })
  })

  it("refuses two packs with the same base and quantity", () => {
    expect(prepareSizesForSave([single300, pack2Input, { ...pack2Input, sku: "OTHER" }], [])).toMatchObject({
      ok: false,
      error: expect.stringContaining("two sizes named"),
    })
  })

  it("keeps at least one single size visible, and a visible pack needs a visible base", () => {
    expect(prepareSizesForSave([{ ...single300, hidden: true }, { ...pack2Input, hidden: true }], [])).toMatchObject({
      ok: false,
      error: "At least one single size must stay visible.",
    })
    expect(prepareSizesForSave([{ ...single300, hidden: true }, { ...single300, size: "500ml", sku: "S5" }, pack2Input], [])).toMatchObject({
      ok: false,
      error: expect.stringContaining("is hidden"),
    })
  })

  it("prefills weight as quantity x base weight", () => {
    expect(defaultPackWeight(3, 0.35)).toBe(1.05)
    expect(defaultPackWeight(2, undefined)).toBeUndefined()
  })
})

describe("prepareSizesForSave: saved sizes can't be deleted or reordered", () => {
  const withIds = () =>
    prepared([single300, threePlusOne, pack2Input]).map((s) => ({ ...s, _id: new mongoose.Types.ObjectId().toString() }))

  it("refuses a delete, a reorder, or a saved id moved to a new position", () => {
    const saved = withIds()
    expect(prepareSizesForSave([saved[0], saved[1]], saved)).toMatchObject({ ok: false, error: expect.stringContaining("Hide them instead") })
    expect(prepareSizesForSave([saved[1], saved[0], saved[2]], saved)).toMatchObject({ ok: false })
    expect(prepareSizesForSave([saved[0], { ...threePlusOne }, saved[2], saved[1]], saved)).toMatchObject({ ok: false })
  })

  it("keeps a saved pack the same pack, and a saved single a single", () => {
    const saved = withIds()
    expect(prepareSizesForSave([saved[0], saved[1], { ...saved[2], packOf: 3 }], saved)).toMatchObject({ ok: false })
    expect(prepareSizesForSave([saved[0], { ...saved[1], ...pack2Input, packOf: 4 }, saved[2]], saved)).toMatchObject({ ok: false })
    expect(prepareSizesForSave([saved[0], saved[1], { ...saved[2], packOf: undefined }], saved)).toMatchObject({ ok: false })
  })

  it("allows hiding and appending", () => {
    const saved = withIds()
    const result = prepareSizesForSave(
      [saved[0], { ...saved[1], hidden: true }, saved[2], { ...pack2Input, packOf: 4, sku: "P4", weight: 1.4 }],
      saved
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.sizes.map((s) => s._id)).toEqual([saved[0]._id, saved[1]._id, saved[2]._id, undefined])
      expect(result.sizes[1].hidden).toBe(true)
    }
  })

  it("the admin form can only remove sizes that were never saved", () => {
    const saved = withIds()
    expect(removeUnsavedSize(saved, 1)).toMatchObject({ ok: false })
    const unsaved = [single300, { ...single300, size: "500ml", price: 450 }, { ...pack2Input, packBaseIndex: 1 }]
    expect(removeUnsavedSize(unsaved, 1)).toMatchObject({ ok: false }) // a pack is built on it
    const moved = removeUnsavedSize([single300, { ...single300, size: "100ml" }, { ...single300, size: "500ml" }, { ...pack2Input, packBaseIndex: 2 }], 1)
    expect(moved.ok && moved.sizes[2]).toMatchObject({ packBaseIndex: 1 })
  })
})

// ── Product routes ─────────────────────────────────────────────────────────

describe("product routes: admin only, checked on the server", () => {
  it("refuses non-admins and signed-out users without changing anything", async () => {
    const product = await makeProduct()
    const before = await sizesAsForm(product._id)
    for (const session of [asCustomer, () => vi.mocked(getServerSession).mockResolvedValue(null)]) {
      session()
      const res = await putProduct(product._id.toString(), editBody([before[0], { ...before[1], hidden: true }, before[2], before[3]]))
      expect(res.status).toBe(403)
      const created = await productsPOST(jsonRequest("/api/products", "POST", { ...editBody([single300, pack2Input]), slug: "x" }))
      expect(created.status).toBe(403)
    }
    expect(await sizesAsForm(product._id)).toEqual(before)
    expect(await Product.countDocuments()).toBe(1)
  })

  it("refuses deleting or reordering saved sizes, and keeps Shiprocket ids unchanged", async () => {
    asAdmin()
    const product = await makeProduct()
    const map = new Map()
    const variantsBefore = mapProductToShiprocket(await Product.findById(product._id).lean(), map).variants
    const sizes = await sizesAsForm(product._id)

    const deleted = await putProduct(product._id.toString(), editBody([sizes[0], sizes[2], sizes[3]]))
    expect(deleted.status).toBe(400)
    expect((await deleted.json()).error).toContain("Hide them instead")
    const reordered = await putProduct(product._id.toString(), editBody([sizes[1], sizes[0], sizes[2], sizes[3]]))
    expect(reordered.status).toBe(400)
    expect(await sizesAsForm(product._id)).toEqual(sizes)

    // Hiding the 3+1 and adding a Pack of 4 works and moves nothing
    const ok = await putProduct(
      product._id.toString(),
      editBody([sizes[0], { ...sizes[1], hidden: true }, sizes[2], sizes[3], { ...pack2Input, packOf: 4, sku: "FAKE-FW-300-P4", weight: 1.4 }])
    )
    expect(ok.status).toBe(200)
    const after: any = await Product.findById(product._id).lean()
    expect(after.sizes.map((s: any) => String(s._id)).slice(0, 4)).toEqual(sizes.map((s: any) => s._id))
    const variantsAfter = mapProductToShiprocket(after, map).variants
    expect(variantsAfter.map((v: any) => v.id)).toEqual([501000, 501001, 501002, 501003, 501004])
    for (const i of [0, 2, 3]) {
      expect(variantsAfter[i]).toMatchObject({ id: variantsBefore[i].id, price: variantsBefore[i].price, sku: variantsBefore[i].sku })
    }
    // The hidden 3+1 keeps its id and price but can't be sold
    expect(variantsAfter[1]).toMatchObject({ id: 501001, price: "447", quantity: 0 })
    expect(variantsAfter[4]).toMatchObject({ title: "Pack of 4 (300ml)", price: "1080", compare_at_price: "1200" })
    expect(notifyProductWebhook).toHaveBeenCalledTimes(1)
  })

  it("re-prices % off packs when the base price changes, and refuses a final-price pack left at or above full price", async () => {
    asAdmin()
    const product = await makeProduct()
    const sizes = await sizesAsForm(product._id)
    const raised = await putProduct(product._id.toString(), editBody([{ ...sizes[0], price: 320 }, sizes[1], sizes[2], sizes[3]]))
    expect(raised.status).toBe(200)
    const after: any = await Product.findById(product._id).lean()
    expect(after.sizes[2]).toMatchObject({ price: 640, discountPrice: 576 })
    expect(after.sizes[3]).toMatchObject({ price: 960, discountPrice: 765 })

    const lowered = await putProduct(product._id.toString(), editBody([{ ...sizes[0], price: 250 }, sizes[1], sizes[2], sizes[3]]))
    expect(lowered.status).toBe(400)
    expect((await lowered.json()).error).toContain("must be below the full price ₹750")
    expect((await Product.findById(product._id).lean() as any).sizes[0].price).toBe(320)
  })

  it("an edit that doesn't send sizes leaves them alone", async () => {
    asAdmin()
    const product = await makeProduct()
    const before = await sizesAsForm(product._id)
    const res = await putProduct(product._id.toString(), { ...editBody([]), sizes: undefined, name: "Renamed fake" })
    expect(res.status).toBe(200)
    expect(await sizesAsForm(product._id)).toEqual(before)
  })

  it("creates a product with a pack, and refuses an invalid one without creating anything", async () => {
    asAdmin()
    const bad = await productsPOST(jsonRequest("/api/products", "POST", { ...editBody([single300, { ...pack2Input, sku: "" }]), slug: "bad" }))
    expect(bad.status).toBe(400)
    const packOnly = await productsPOST(jsonRequest("/api/products", "POST", { ...editBody([pack2Input]), slug: "bad2" }))
    expect(packOnly.status).toBe(400)
    expect(await Product.countDocuments()).toBe(0)

    const res = await productsPOST(jsonRequest("/api/products", "POST", { ...editBody([single300, pack2Input]), slug: "good" }))
    expect(res.status).toBe(201)
    const created: any = await Product.findOne({ slug: "good" }).lean()
    expect(created.sizes[1]).toMatchObject({ size: "Pack of 2 (300ml)", price: 600, discountPrice: 540, packOf: 2 })
  })
})

// ── One price everywhere ───────────────────────────────────────────────────

describe("the same pack price everywhere, during and after a flash sale", () => {
  for (const flash of [false, true]) {
    it(flash ? "during a 30% flash sale on the product" : "with no flash sale", async () => {
      const product = await makeProduct()
      if (flash) await startFlashSale(product._id, 30)
      const map = await getActiveFlashSaleMap()
      const lean: any = await Product.findById(product._id).lean()
      const pack = lean.sizes[2]

      // Pricing (product page and every server path use these rules)
      expect(resolveCurrentPrice(lean, map, pack)).toEqual({ price: 600, discountPrice: 540, flashSale: null })
      // The single does follow the flash sale; the existing 3+1 keeps its old behaviour (flash wins)
      expect(resolveCurrentPrice(lean, map, lean.sizes[0]).discountPrice).toBe(flash ? 210 : undefined)
      expect(resolveCurrentPrice(lean, map, lean.sizes[1]).discountPrice).toBe(flash ? 417 : 447)

      // Product page cards: Pack of 1, then the visible Pack of 2 (hidden Pack of 3 left out).
      // During the flash sale 2 singles cost 420, less than the pack's 540, so the pack isn't shown.
      const cards = buildPackOptions(lean.sizes, 0, (s: any) => {
        const r = resolveCurrentPrice(lean, map, s)
        return { price: r.price, payable: r.discountPrice ?? r.price }
      })
      expect(cards.map((c) => [c.name, c.finalPrice])).toEqual(
        flash ? [["Pack of 1 (300ml)", 210]] : [["Pack of 1 (300ml)", 300], ["Pack of 2 (300ml)", 540]]
      )

      // Cart: the browser re-prices from GET /api/products (flash info merged in)
      const cartItem: any = {
        productId: String(product._id),
        name: "Fake Neem Face Wash",
        price: 600,
        discountPrice: 540,
        quantity: 1,
        image: "",
        company: { name: "Nezal", slug: "nezal" },
        selectedSize: { ...sizeRef(pack), stock: 10 },
      }
      const productJson = { ...JSON.parse(JSON.stringify(lean)), flashSale: map.get(String(product._id)) ?? null }
      const repriced = repriceCartItems([cartItem], [productJson])
      expect(repriced.changes).toEqual({})
      expect(payablePrice(repriced.items[0])).toBe(540)

      // Saved cart (cart mirror / hydration)
      const user = await User.create({ email: "cart.user@example.test", name: "Cart User", role: "user" })
      await Cart.create({ user: user._id, status: "active", items: [{ product: product._id, quantity: 1, selectedSize: sizeRef(pack) }] })
      const serialized = await getSerializedCartForIdentity({ kind: "user", userId: user._id.toString() })
      expect(serialized.items[0]).toMatchObject({ price: 600, discountPrice: 540 })
      expect(serialized.items[0].flashSale).toBeUndefined()

      // Shiprocket catalogue
      const variant = mapProductToShiprocket(lean, map).variants[2]
      expect(variant).toMatchObject({ id: 501002, price: "540", compare_at_price: "600", sku: "FAKE-FW-300-P2", quantity: 10 })

      // Our order route (COD)
      const orderRes = await ordersPOST(
        jsonRequest("/api/orders", "POST", {
          items: [{ product: String(product._id), quantity: 1, selectedSize: sizeRef(pack) }],
          shippingAddress: shippingAddress(),
          paymentMethod: "cod",
          totalAmount: 540,
        })
      )
      expect(orderRes.status).toBe(201)
      const ourOrder: any = await Order.findById((await orderRes.json()).orderId).lean()
      expect(ourOrder.items[0]).toMatchObject({ price: 540, quantity: 1 })
      expect(ourOrder.items[0].selectedSize.size).toBe("Pack of 2 (300ml)")
      expect(ourOrder.totalAmount).toBe(540)

      // Shiprocket checkout order (webhook), with its emails
      vi.mocked(sendEmail).mockClear()
      const { order } = await upsertShiprocketCheckoutOrder(
        webhookPayload(`fake-oid-${flash}`, [{ variant_id: 501002, quantity: 1 }], 540),
        "webhook"
      )
      expect(order.items[0]).toMatchObject({ price: 540, quantity: 1 })
      expect(order.items[0].selectedSize.size).toBe("Pack of 2 (300ml)")
      expect(order.totalAmount).toBe(540)
      expect(order.needsReview).toBe(false)
      const htmls = vi.mocked(sendEmail).mock.calls.map(([arg]: any[]) => String(arg.html))
      expect(htmls).toHaveLength(2) // customer + admin
      for (const html of htmls) {
        expect(html).toContain("Pack of 2 (300ml)")
        expect(html).toContain("540")
      }
    })
  }

  it("after the flash sale ends, the pack and the single are back to normal and the pack shows again", async () => {
    const product = await makeProduct()
    const sale = await startFlashSale(product._id, 30)
    await FlashSale.updateOne({ _id: sale._id }, { endsAt: new Date(Date.now() - 1000) })
    const map = await getActiveFlashSaleMap()
    const lean: any = await Product.findById(product._id).lean()
    expect(map.size).toBe(0)
    expect(resolveCurrentPrice(lean, map, lean.sizes[2]).discountPrice).toBe(540)
    expect(resolveCurrentPrice(lean, map, lean.sizes[0]).discountPrice).toBeUndefined()
    expect(mapProductToShiprocket(lean, map).variants[2].price).toBe("540")
  })
})

// ── Stock ──────────────────────────────────────────────────────────────────

describe("stock through the Shiprocket webhook", () => {
  it("buying 1 and then 2 of a pack takes 1 and 2 from the pack's own stock only", async () => {
    const product = await makeProduct()
    await upsertShiprocketCheckoutOrder(webhookPayload("stock-1", [{ variant_id: 501002, quantity: 1 }], 540), "webhook")
    let p: any = await Product.findById(product._id).lean()
    expect(p.sizes.map((s: any) => s.stock)).toEqual([50, 20, 9, 5])

    await upsertShiprocketCheckoutOrder(webhookPayload("stock-2", [{ variant_id: 501002, quantity: 2 }], 1080), "webhook")
    // A repeated delivery of the same order changes nothing
    await upsertShiprocketCheckoutOrder(webhookPayload("stock-2", [{ variant_id: 501002, quantity: 2 }], 1080), "webhook")
    p = await Product.findById(product._id).lean()
    expect(p.sizes.map((s: any) => s.stock)).toEqual([50, 20, 7, 5])
    const order: any = await Order.findOne({ shiprocketPlatformOrderId: "stock-2" }).lean()
    expect(order.items[0]).toMatchObject({ quantity: 2, price: 540 })
  })
})

// ── Hidden sizes ───────────────────────────────────────────────────────────

describe("hidden sizes and packs can't be bought", () => {
  const hiddenPack = { size: "Pack of 3 (300ml)", sku: "FAKE-FW-300-P3" }

  it("are never offered on cards, the size selector or as pack cards", async () => {
    const product = await makeProduct()
    const lean: any = await Product.findById(product._id).lean()
    expect(shopperSizes(lean.sizes).map((s: any) => s.size)).toEqual(["300ml", "3+1 (100g x 4)"])
    const cards = buildPackOptions(lean.sizes, 0, (s: any) => ({ price: s.price, payable: s.discountPrice ?? s.price }))
    expect(cards.map((c) => c.name)).not.toContain("Pack of 3 (300ml)")
  })

  it("Shiprocket checkout refuses them, even from an old cart, without calling Shiprocket", async () => {
    const product = await makeProduct()
    const res = await initiatePOST(
      jsonRequest("/api/shiprocket/initiate-checkout", "POST", {
        cartItems: [{ productId: String(product._id), quantity: 1, selectedSize: hiddenPack }],
      })
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain("Pack of 3 (300ml)")
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("https://checkout-api.shiprocket.com/"))).toBe(false)

    // A visible pack still starts checkout with its own variant id
    const ok = await initiatePOST(
      jsonRequest("/api/shiprocket/initiate-checkout", "POST", {
        cartItems: [{ productId: String(product._id), quantity: 1, selectedSize: { size: "Pack of 2 (300ml)", sku: "FAKE-FW-300-P2" } }],
      })
    )
    expect(ok.status).toBe(200)
    const call = fetchMock.mock.calls.find(([url]) => String(url).startsWith("https://checkout-api.shiprocket.com/"))
    expect(JSON.parse(String(call![1].body)).cart_data.items).toEqual([{ variant_id: "501002", quantity: 1 }])
    expect((await ok.json()).tracking.value).toBe(540)
  })

  it("our order route refuses them (COD and CCAvenue)", async () => {
    const product = await makeProduct()
    for (const paymentMethod of ["cod", "ccavenue"]) {
      const res = await ordersPOST(
        jsonRequest("/api/orders", "POST", {
          items: [{ product: String(product._id), quantity: 1, selectedSize: { ...hiddenPack, unit: "ml", quantity: 900, price: 900, discountPrice: 765 } }],
          shippingAddress: shippingAddress(),
          paymentMethod,
          totalAmount: 765,
        })
      )
      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain("no longer available")
    }
    expect(await Order.countDocuments()).toBe(0)
  })

  it("a Razorpay payment can't be started for them", async () => {
    const product = await makeProduct()
    const res = await razorpayCreatePOST(
      jsonRequest("/api/razorpay/create-order", "POST", {
        items: [{ product: String(product._id), quantity: 1, selectedSize: { ...hiddenPack, unit: "ml", quantity: 900 } }],
        shippingAddress: shippingAddress(),
        totalAmount: 765,
      })
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain("no longer available")
    expect(razorpayOrdersCreate).not.toHaveBeenCalled()
    expect(await Order.countDocuments()).toBe(0)
  })

  it("stay in the Shiprocket catalogue with stock 0, and a webhook for one is flagged for review", async () => {
    const product = await makeProduct()
    const lean: any = await Product.findById(product._id).lean()
    const hidden = mapProductToShiprocket(lean, new Map()).variants[3]
    expect(hidden).toMatchObject({ id: 501003, title: "Pack of 3 (300ml)", quantity: 0 })

    const { order } = await upsertShiprocketCheckoutOrder(webhookPayload("hidden-1", [{ variant_id: 501003, quantity: 1 }], 765), "webhook")
    expect(order.needsReview).toBe(true)
    expect(order.reviewNotes.join(" ")).toContain("hidden size")
  })
})

// ── Existing products ──────────────────────────────────────────────────────

describe("existing products and 3+1 sizes are unchanged", () => {
  it("keep their Shiprocket ids, prices and stock in the catalogue", async () => {
    // Saved the way products are today: no pack or hidden fields at all
    await Product.collection.insertOne({
      numericId: 77,
      name: "Fake Lemon Soap",
      slug: "fake-lemon-soap",
      price: 149,
      discountPrice: 137,
      salePercentage: 8,
      saleSource: "collection",
      company: COMPANY,
      sku: "FAKE-LS",
      stock: 0,
      isActive: true,
      sizes: [
        { _id: new mongoose.Types.ObjectId(), size: "100g", unit: "g", price: 149, stock: 100, sku: "FAKE-LS-100" },
        { _id: new mongoose.Types.ObjectId(), size: "3+1 (100g x 4)", unit: "g", price: 596, discountPrice: 447, stock: 100, sku: "FAKE-LS-3P1" },
      ],
    })
    const lean: any = await Product.findOne({ numericId: 77 }).lean()
    const variants = mapProductToShiprocket(lean, new Map()).variants
    expect(variants.map((v: any) => [v.id, v.price, v.compare_at_price, v.quantity])).toEqual([
      [77000, "137", "149", 100],
      [77001, "447", "596", 100],
    ])
    expect(shopperSizes(lean.sizes)).toHaveLength(2)
    // A product with no sizes keeps its single default variant
    const noSizes = mapProductToShiprocket({ ...lean, sizes: [] }, new Map()).variants
    expect(noSizes).toHaveLength(1)
    expect(noSizes[0].id).toBe(77000)
  })

  it("re-saving an existing product through the admin route keeps every id and price", async () => {
    asAdmin()
    const { insertedId } = await Product.collection.insertOne({
      numericId: 78,
      name: "Fake Rose Soap",
      slug: "fake-rose-soap",
      price: 149,
      company: COMPANY,
      sku: "FAKE-RS",
      stock: 0,
      isActive: true,
      sizes: [
        { _id: new mongoose.Types.ObjectId(), size: "100g", unit: "g", quantity: 100, price: 149, stock: 100, sku: "FAKE-RS-100" },
        { _id: new mongoose.Types.ObjectId(), size: "3+1 (100g x 4)", unit: "g", quantity: 400, price: 596, discountPrice: 447, stock: 100, sku: "FAKE-RS-3P1" },
      ],
    })
    const before = mapProductToShiprocket(await Product.findById(insertedId).lean(), new Map()).variants
    const res = await putProduct(String(insertedId), { ...editBody(await sizesAsForm(insertedId)), name: "Fake Rose Soap", slug: "fake-rose-soap", price: 149 })
    expect(res.status).toBe(200)
    const after = mapProductToShiprocket(await Product.findById(insertedId).lean(), new Map()).variants
    expect(after.map((v: any) => [v.id, v.price, v.compare_at_price, v.sku, v.quantity])).toEqual(
      before.map((v: any) => [v.id, v.price, v.compare_at_price, v.sku, v.quantity])
    )
  })
})
