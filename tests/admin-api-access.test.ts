// Who may use the admin API routes. Every route is called signed out, as a
// customer, as an account that is no longer an admin, and as an admin.
// Refused calls must leave the database exactly as it was; the public reads
// must keep working for everyone and leave out hidden items.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"
import mongoose from "mongoose"
import { NextRequest } from "next/server"
import { User } from "@/lib/models/user"
import { Product } from "@/lib/models/product"
import { Company } from "@/lib/models/company"
import { Category } from "@/lib/models/category"
import { Concern } from "@/lib/models/concern"
import { Ritual } from "@/lib/models/ritual"
import { FlashSale } from "@/lib/models/flashsale"
import { Coupon } from "@/lib/models/coupon"
import { Promo } from "@/lib/models/promo"
import { HomeBanner } from "@/lib/models/homeBanner"
import { HeroProduct } from "@/lib/models/heroProduct"
import { Review } from "@/lib/models/review"
import { Order } from "@/lib/models/order"
import { connectTestDb, disconnectTestDb } from "./setup-db"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))
vi.mock("@/lib/shiprocket-webhooks", () => ({
  notifyProductWebhook: vi.fn(async () => true),
  notifyCollectionWebhook: vi.fn(async () => true),
}))
vi.mock("@/lib/shiprocket", () => ({
  createShiprocketOrderForOrder: vi.fn(async () => ({ shiprocketOrderId: 1, shiprocketShipmentId: 2 })),
  cancelShiprocketOrder: vi.fn(async () => ({})),
  getShiprocketOrderStatus: vi.fn(async () => ({ status: "NEW", raw: {} })),
}))
vi.mock("@/lib/bunny", () => ({
  isBunnyUrl: (url: string) => url.startsWith("https://cdn.fake.test/"),
  bunnyPathFromUrl: (url: string) => url.replace("https://cdn.fake.test/", ""),
  uploadToBunny: vi.fn(async (path: string) => `https://cdn.fake.test/${path}`),
  deleteFromBunny: vi.fn(async () => {}),
  deleteFromBunnyByUrl: vi.fn(async () => {}),
}))
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: vi.fn(async () => true),
}))
import { getServerSession } from "next-auth"
import { createShiprocketOrderForOrder, cancelShiprocketOrder, getShiprocketOrderStatus } from "@/lib/shiprocket"
import { uploadToBunny, deleteFromBunny, deleteFromBunnyByUrl } from "@/lib/bunny"
import { sendEmail } from "@/lib/email"

const outside = [
  createShiprocketOrderForOrder, cancelShiprocketOrder, getShiprocketOrderStatus,
  uploadToBunny, deleteFromBunny, deleteFromBunnyByUrl, sendEmail,
]

type Ids = Record<string, string>
let ids: Ids

const DAY = 86_400_000
const IMG = "https://cdn.fake.test/uploads/a.jpg"

async function seed() {
  await mongoose.connection.db!.dropDatabase()
  await User.create([
    { email: "admin@fake.test", name: "Admin", role: "admin" },
    { email: "customer@fake.test", name: "Customer", role: "user" },
  ])
  const target = await User.create({ email: "target@fake.test", name: "Target" })
  const company: any = await Company.create({ name: "Fake Brand", slug: "fake-brand", isActive: true })
  await Company.create({ name: "Hidden Brand", slug: "hidden-brand", isActive: false })
  const category = await Category.create({ name: "Face", slug: "face", company: company._id, isActive: true })
  await Category.create({ name: "Hidden", slug: "hidden", company: company._id, isActive: false })
  const make = (slug: string, isActive = true): Promise<any> =>
    Product.create({
      name: `Fake ${slug}`, slug, sku: `SKU-${slug}`, price: 100, stock: 5, image: "/a.jpg",
      company: company._id, category: category._id, isActive,
    } as any) as any
  const product = await make("soap")
  const other = await make("cream")
  await make("hidden-soap", false)
  company.carouselImages = [{ url: "/c.jpg", title: "C" }]
  company.newArrivals = [{ productId: product._id, title: "New", image: "/n.jpg" }]
  company.newArrivalsSettings = { isVisible: false, limit: 5 }
  company.shopByConcern = [
    { title: "Shown", image: "/s.jpg", product: product._id, isActive: true },
    { title: "Hidden", image: "/s.jpg", product: product._id, isActive: false },
  ]
  await company.save()
  const [concern] = await Concern.create([
    { label: "Acne", slug: "acne", isActive: true },
    { label: "Hidden", slug: "hidden-concern", isActive: false },
  ])
  const [ritual] = await Ritual.create([
    { name: "Glow", slug: "glow", isActive: true },
    { name: "Hidden", slug: "hidden-ritual", isActive: false },
  ])
  const now = Date.now()
  const [sale] = await FlashSale.create([
    { name: "Now", discountPercent: 10, startsAt: new Date(now - DAY), endsAt: new Date(now + DAY), products: [product._id] },
    { name: "Later", discountPercent: 20, startsAt: new Date(now + DAY), endsAt: new Date(now + 2 * DAY), products: [] },
  ])
  await Coupon.create({ code: "FAKE10", discountType: "flat", discountValue: 10, maxUses: 5 } as any)
  const [promo] = await Promo.create([
    { title: "Shown", message: "Hi", isActive: true },
    { title: "Hidden", message: "Hi", isActive: false },
  ])
  const banner = await HomeBanner.create({ url: "/b.jpg", isActive: true })
  const hero = await HeroProduct.create({ productId: product._id, isActive: true, sortOrder: 0 })
  await HeroProduct.create({ productId: other._id, isActive: false, sortOrder: 1 })
  const extra = await make("lotion")
  const review = await Review.create({
    product: product._id, company: company._id, user: target._id, rating: 5, comment: "Nice",
    userName: "Target", userEmail: "target@fake.test", status: "pending",
  } as any)
  const order: any = await Order.create({
    orderNumber: "FAKE-1", guestEmail: "guest@fake.test", guestName: "Guest", totalAmount: 100, subtotal: 100,
    items: [{ product: product._id, quantity: 1, price: 100 }],
    paymentMethod: "cod", paymentStatus: "pending", orderStatus: "pending", needsReview: true, reviewNotes: ["Check"],
    shippingAddress: { name: "Guest", phone: "9000000000", address: "1 Fake Street", city: "Pune", state: "Maharashtra", pincode: "411001" },
  } as any)
  // For the status sync, which needs a linked shipment
  const shipped: any = await Order.create({ ...order.toObject(), _id: undefined, orderNumber: "FAKE-2", shiprocketOrderId: 77 })
  ids = {
    target: String(target._id), company: String(company._id), category: String(category._id),
    product: String(product._id), other: String(other._id), extra: String(extra._id),
    image: String(company.carouselImages[0]._id), item: String(company.shopByConcern[0]._id), item2: String(company.shopByConcern[1]._id),
    concern: String(concern._id), ritual: String(ritual._id), sale: String(sale._id), promo: String(promo._id),
    banner: String(banner._id), hero: String(hero._id), review: String(review._id),
    order: String(order._id), shipped: String(shipped._id),
  }
}

/** Every document in the database (collections still empty are left out) */
async function dump() {
  const db = mongoose.connection.db!
  const out: Record<string, unknown> = {}
  for (const { name } of await db.listCollections().toArray()) out[name] = await db.collection(name).find().sort({ _id: 1 }).toArray()
  return JSON.stringify(Object.entries(out).filter(([, docs]) => (docs as unknown[]).length).sort(([a], [b]) => a.localeCompare(b)))
}

const as = {
  signedOut: () => vi.mocked(getServerSession).mockResolvedValue(null),
  customer: () => vi.mocked(getServerSession).mockResolvedValue({ user: { id: "c", name: "Customer", email: "customer@fake.test", role: "user" } } as any),
  // Signed in while an admin, but the account isn't one any more
  formerAdmin: () => vi.mocked(getServerSession).mockResolvedValue({ user: { id: "c", name: "Customer", email: "customer@fake.test", role: "admin" } } as any),
  admin: () => vi.mocked(getServerSession).mockResolvedValue({ user: { id: String(new mongoose.Types.ObjectId()), name: "Admin", email: "admin@fake.test", role: "admin" } } as any),
}

type Case = {
  path: string // folder under app/api
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  params?: () => Record<string, string>
  body?: () => unknown
  query?: string
  form?: () => FormData
}
// Vite resolves these globs, so the test never builds an import path by hand
// @ts-expect-error -- added by Vite, not part of the project types
const modules: Record<string, () => Promise<unknown>> = import.meta.glob("../app/api/**/route.ts")

async function call(c: Case) {
  const mod: any = await modules[`../app/api/${c.path}/route.ts`]()
  const body = c.form ? c.form() : c.body ? JSON.stringify(c.body()) : undefined
  const req = new NextRequest(`http://localhost/api/x${c.query ?? ""}`, {
    method: c.method,
    ...(c.body ? { headers: { "Content-Type": "application/json" } } : {}),
    ...(body !== undefined ? { body: body as any } : {}),
  })
  return (await mod[c.method](req, { params: Promise.resolve(c.params?.() ?? {}) })) as Response
}

const co = () => ({ id: ids.company })
const productBody = () => ({
  name: "Fake New", slug: "fake-new", description: "Fake.", price: 100, image: "/a.jpg", images: ["/a.jpg"],
  category: ids.category, company: ids.company, stock: 1, sku: "NEW-1", isActive: true, sizes: [], results: [], usage: "",
})
const saleBody = () => ({ name: "Sale", discountPercent: 5, startsAt: new Date(), endsAt: new Date(Date.now() + DAY), products: [] })

const ADMIN_ONLY: Case[] = [
  { path: "admin/home-carousel", method: "GET" },
  { path: "admin/images/delete", method: "DELETE", body: () => ({ path: IMG }) },
  { path: "admin/orders/[id]", method: "DELETE", params: () => ({ id: ids.order }) },
  { path: "admin/orders/[id]/cancellation", method: "PUT", params: () => ({ id: ids.order }), body: () => ({ action: "admin_cancel" }) },
  { path: "admin/orders/[id]/review", method: "POST", params: () => ({ id: ids.order }), body: () => ({ note: "Done", reasons: ["Check"] }) },
  { path: "admin/orders/[id]/ship", method: "POST", params: () => ({ id: ids.order }) },
  {
    path: "admin/orders/[id]/shipping-address", method: "PATCH", params: () => ({ id: ids.order }),
    body: () => ({ name: "Guest", phone: "9000000001", address: "22 Fake Street, Kothrud", city: "Pune", state: "Maharashtra", pincode: "411038" }),
  },
  { path: "admin/orders/[id]/sync-shiprocket", method: "POST", params: () => ({ id: ids.shipped }) },
  { path: "admin/reviews", method: "GET" },
  { path: "admin/reviews/[id]", method: "PATCH", params: () => ({ id: ids.review }), body: () => ({ action: "approve" }) },
  { path: "admin/reviews/[id]", method: "DELETE", params: () => ({ id: ids.review }) },
  { path: "admin/reviews/[id]/reply", method: "POST", params: () => ({ id: ids.review }), body: () => ({ message: "Thanks" }) },
  { path: "companies", method: "POST", body: () => ({ name: "Second Brand" }) },
  { path: "companies/migrate", method: "POST" },
  { path: "companies/reorder", method: "POST", body: () => ({ companies: [{ _id: ids.company, name: "Fake Brand" }] }) },
  { path: "companies/[id]", method: "PUT", params: co, body: () => ({ name: "Renamed", slug: "renamed", isActive: true }) },
  { path: "companies/[id]", method: "DELETE", params: co },
  { path: "companies/[id]/carousel", method: "POST", params: co, body: () => ({ url: "/new.jpg" }) },
  { path: "companies/[id]/carousel/[imageId]", method: "DELETE", params: () => ({ id: ids.company, imageId: ids.image }) },
  { path: "companies/[id]/new-arrivals", method: "POST", params: co, body: () => ({ productId: ids.other, title: "T", image: "/i.jpg", description: "D" }) },
  { path: "companies/[id]/new-arrivals/[productId]", method: "PUT", params: () => ({ id: ids.company, productId: ids.product }), body: () => ({ title: "T2", image: "/i.jpg", description: "D" }) },
  { path: "companies/[id]/new-arrivals/[productId]", method: "DELETE", params: () => ({ id: ids.company, productId: ids.product }) },
  { path: "companies/[id]/new-arrivals/reorder", method: "PUT", params: co, body: () => ({ productIds: [ids.product] }) },
  { path: "companies/[id]/new-arrivals/settings", method: "PUT", params: co, body: () => ({ isVisible: true, limit: 4 }) },
  { path: "companies/[id]/shop-by-concern", method: "POST", params: co, body: () => ({ title: "T", image: "/i.jpg", productId: ids.other }) },
  { path: "companies/[id]/shop-by-concern/[itemId]", method: "PUT", params: () => ({ id: ids.company, itemId: ids.item }), body: () => ({ title: "T2" }) },
  { path: "companies/[id]/shop-by-concern/[itemId]", method: "DELETE", params: () => ({ id: ids.company, itemId: ids.item }) },
  { path: "companies/[id]/shop-by-concern/reorder", method: "PUT", params: co, body: () => ({ itemIds: [ids.item2, ids.item] }) },
  { path: "companies/[id]/shop-by-concern/settings", method: "PUT", params: co, body: () => ({ isVisible: true, limit: 4 }) },
  { path: "concerns", method: "POST", body: () => ({ label: "Dry", slug: "dry" }) },
  { path: "concerns/[slug]", method: "PUT", params: () => ({ slug: "acne" }), body: () => ({ label: "Acne 2" }) },
  { path: "concerns/[slug]", method: "PATCH", params: () => ({ slug: "acne" }), body: () => ({ isActive: false }) },
  { path: "concerns/[slug]", method: "DELETE", params: () => ({ slug: "acne" }) },
  { path: "concerns/reorder", method: "PUT", body: () => ({ concernIds: [ids.concern] }) },
  { path: "coupons/redeem", method: "POST", body: () => ({ code: "FAKE10" }) },
  { path: "flash-sales", method: "POST", body: saleBody },
  { path: "flash-sales/[id]", method: "GET", params: () => ({ id: ids.sale }) },
  { path: "flash-sales/[id]", method: "PUT", params: () => ({ id: ids.sale }), body: saleBody },
  { path: "flash-sales/[id]", method: "PATCH", params: () => ({ id: ids.sale }), body: () => ({ isActive: false }) },
  { path: "flash-sales/[id]", method: "DELETE", params: () => ({ id: ids.sale }) },
  { path: "hero-products", method: "POST", body: () => ({ productId: ids.extra }) },
  { path: "hero-products/[id]", method: "PATCH", params: () => ({ id: ids.hero }), body: () => ({ isActive: false }) },
  { path: "hero-products/[id]", method: "DELETE", params: () => ({ id: ids.hero }) },
  { path: "hero-products/reorder", method: "PUT", body: () => ({ heroProductIds: [ids.hero] }) },
  { path: "home-carousel", method: "POST", body: () => ({ url: "/x.jpg" }) },
  { path: "home-carousel/[id]", method: "PATCH", params: () => ({ id: ids.banner }), body: () => ({ title: "T" }) },
  { path: "home-carousel/[id]", method: "DELETE", params: () => ({ id: ids.banner }) },
  { path: "home-carousel/reorder", method: "POST", body: () => ({ order: [{ id: ids.banner, order: 3 }] }) },
  { path: "home-carousel/search-products", method: "GET", query: "?q=soap" },
  { path: "products", method: "POST", body: productBody },
  { path: "products/[id]", method: "PATCH", params: () => ({ id: ids.product }), body: () => ({ isActive: false }) },
  { path: "products/[id]", method: "PUT", params: () => ({ id: ids.product }), body: () => ({ ...productBody(), name: "Renamed" }) },
  { path: "products/[id]", method: "DELETE", params: () => ({ id: ids.product }) },
  { path: "products/reorder", method: "PUT", body: () => ({ productIds: [ids.other, ids.product] }) },
  { path: "promos", method: "POST", body: () => ({ title: "T", message: "M" }) },
  { path: "promos/[id]", method: "PUT", params: () => ({ id: ids.promo }), body: () => ({ title: "T2", message: "M" }) },
  { path: "promos/[id]", method: "DELETE", params: () => ({ id: ids.promo }) },
  { path: "rituals", method: "POST", body: () => ({ name: "Calm", slug: "calm" }) },
  { path: "rituals/[slug]", method: "PUT", params: () => ({ slug: "glow" }), body: () => ({ name: "Glow 2" }) },
  { path: "rituals/[slug]", method: "PATCH", params: () => ({ slug: "glow" }), body: () => ({ isActive: false }) },
  { path: "rituals/[slug]", method: "DELETE", params: () => ({ slug: "glow" }) },
  { path: "rituals/reorder", method: "PUT", body: () => ({ ritualIds: [ids.ritual] }) },
  {
    path: "upload", method: "POST",
    form: () => { const f = new FormData(); f.append("files", new File(["x"], "a.png", { type: "image/png" })); return f },
  },
  { path: "users", method: "GET" },
  { path: "users/[id]", method: "PUT", params: () => ({ id: ids.target }), body: () => ({ name: "New name" }) },
  { path: "users/[id]", method: "DELETE", params: () => ({ id: ids.target }) },
]

beforeAll(async () => {
  await connectTestDb()
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no outside calls in tests") }))
  vi.spyOn(console, "log").mockImplementation(() => {})
})
afterAll(async () => {
  vi.unstubAllGlobals()
  await disconnectTestDb()
})
beforeEach(async () => {
  await seed()
  vi.mocked(getServerSession).mockReset()
  outside.forEach((f) => vi.mocked(f as any).mockClear())
})

describe("admin-only routes", () => {
  it.each(ADMIN_ONLY.map((c) => [`${c.method} ${c.path}`, c] as const))("%s", async (_name, c) => {
    const before = await dump()
    for (const who of ["signedOut", "customer", "formerAdmin"] as const) {
      as[who]()
      const res = await call(c)
      expect([401, 403], who).toContain(res.status)
      const body = await res.json()
      expect(Object.keys(body).filter((k) => k !== "error" && k !== "success"), who).toEqual([])
    }
    expect(await dump()).toBe(before)
    outside.forEach((f) => expect(f).not.toHaveBeenCalled())

    as.admin()
    const res = await call(c)
    const text = await res.clone().text()
    expect(res.status, text).toBeLessThan(300)
    if (c.method !== "GET" && !["admin/images/delete", "admin/orders/[id]/sync-shiprocket", "upload"].includes(c.path)) {
      expect(await dump()).not.toBe(before)
    }
  })
})

describe("public lists leave hidden items to admins", () => {
  const LISTS: { path: string; query: string; count: (b: any) => number; everyone: number; admin: number; params?: () => Record<string, string> }[] = [
    { path: "concerns", query: "?all=true", count: (b) => b.concerns.length, everyone: 1, admin: 2 },
    { path: "rituals", query: "?all=true", count: (b) => b.rituals.length, everyone: 1, admin: 2 },
    { path: "hero-products", query: "?all=true", count: (b) => b.heroProducts.length, everyone: 1, admin: 2 },
    { path: "flash-sales", query: "?all=true", count: (b) => b.sales.length, everyone: 1, admin: 2 },
    { path: "companies", query: "?all=true", count: (b) => b.length, everyone: 1, admin: 2 },
    { path: "categories", query: "?all=true&flat=true", count: (b) => b.length, everyone: 1, admin: 2 },
    { path: "promos", query: "", count: (b) => b.length, everyone: 1, admin: 2 },
    { path: "companies/[id]/new-arrivals", query: "?all=true", params: co, count: (b) => b.newArrivals.length, everyone: 0, admin: 1 },
    { path: "products", query: "?includeInactive=true&limit=50", count: (b) => b.products.length, everyone: 3, admin: 4 },
    { path: "companies/[id]/shop-by-concern", query: "?all=true", params: co, count: (b) => (b.shopByConcern ?? b.items).length, everyone: 1, admin: 2 },
  ]
  it.each(LISTS.map((l) => [l.path, l] as const))("%s", async (_name, l) => {
    const get = async () => {
      const res = await call({ path: l.path, method: "GET", query: l.query, params: l.params })
      expect(res.status).toBe(200)
      return l.count(await res.json())
    }
    for (const who of ["signedOut", "customer", "formerAdmin"] as const) {
      as[who]()
      expect(await get(), who).toBe(l.everyone)
    }
    as.admin()
    expect(await get()).toBe(l.admin)
  })

  it("one hidden concern", async () => {
    const c: Case = { path: "concerns/[slug]", method: "GET", query: "?admin=true", params: () => ({ slug: "hidden-concern" }) }
    for (const who of ["signedOut", "customer", "formerAdmin"] as const) {
      as[who]()
      expect((await call(c)).status, who).toBe(404)
    }
    as.admin()
    expect((await call(c)).status).toBe(200)
  })
})

describe("public routes work without signing in", () => {
  const PUBLIC: Case[] = [
    { path: "products", method: "GET" },
    { path: "products/[id]", method: "GET", params: () => ({ id: ids.product }) },
    { path: "products/[id]/reviews", method: "GET", params: () => ({ id: ids.product }) },
    { path: "products/reviews/all", method: "GET" },
    { path: "concerns", method: "GET" },
    { path: "concerns/[slug]", method: "GET", params: () => ({ slug: "acne" }) },
    { path: "rituals", method: "GET" },
    { path: "rituals/[slug]", method: "GET", params: () => ({ slug: "glow" }) },
    { path: "flash-sales", method: "GET" },
    { path: "companies", method: "GET" },
    { path: "companies/[id]", method: "GET", params: co },
    { path: "companies/[id]/new-arrivals", method: "GET", params: co },
    { path: "companies/[id]/shop-by-concern", method: "GET", params: co },
    { path: "categories", method: "GET" },
    { path: "collections", method: "GET" },
    { path: "hero-products", method: "GET" },
    { path: "home-carousel", method: "GET" },
    { path: "promos", method: "GET", query: "?active=true" },
    { path: "blogs", method: "GET" },
    { path: "search", method: "GET", query: "?q=soap" },
    { path: "admin/payment-settings", method: "GET" }, // read by the cart and checkout
    { path: "coupons/validate", method: "POST", body: () => ({ code: "FAKE10", cartTotal: 500 }) },
  ]
  it.each(PUBLIC.map((c) => [`${c.method} ${c.path}${c.query ?? ""}`, c] as const))("%s", async (_name, c) => {
    as.signedOut()
    expect((await call(c)).status).toBe(200)
  })
})
