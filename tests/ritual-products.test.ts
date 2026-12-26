// Per-product size and card image in a ritual (lib/ritual-products.ts), and the
// ritual APIs that save and show them. Fake data, in-memory database.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"
import { NextRequest } from "next/server"
import mongoose from "mongoose"
import { Ritual } from "@/lib/models/ritual"
import { Product } from "@/lib/models/product"
import { Company } from "@/lib/models/company"
import { FlashSale } from "@/lib/models/flashsale"
import { User } from "@/lib/models/user"
import { connectTestDb, disconnectTestDb } from "./setup-db"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
import { getServerSession } from "next-auth"

let wash: any
let soap: any
let list: typeof import("@/app/api/rituals/route")
let one: typeof import("@/app/api/rituals/[slug]/route")

beforeAll(async () => {
  await connectTestDb()
  list = await import("@/app/api/rituals/route")
  one = await import("@/app/api/rituals/[slug]/route")
})
afterAll(disconnectTestDb)

beforeEach(async () => {
  await Promise.all([Ritual, Product, Company, FlashSale, User].map((m: any) => m.deleteMany({})))
  await User.create([{ email: "admin@fake.test", name: "A", role: "admin" }, { email: "c@fake.test", name: "C", role: "user" }])
  signIn("admin@fake.test")
  const company = await Company.create({ name: "Fake", slug: "fake" })
  wash = await Product.create({
    name: "Fake wash", slug: "w", sku: "W", price: 200, stock: 9, company: company._id, image: "/w.jpg", images: ["/w.jpg"], salePercentage: 10, discountPrice: 180,
    sizes: [
      { size: "100ml", unit: "ml", quantity: 100, price: 200, stock: 5, sku: "W1" },
      { size: "250ml", unit: "ml", quantity: 250, price: 400, stock: 5, sku: "W2" },
      { size: "50ml", unit: "ml", quantity: 50, price: 120, stock: 5, sku: "W3", hidden: true },
      { size: "500ml", unit: "ml", quantity: 500, price: 700, stock: 0, sku: "W4" },
      { size: "Pack of 2 (100ml)", unit: "ml", quantity: 200, price: 400, discountPrice: 330, stock: 4, sku: "WP2", packOf: 2, packBaseIndex: 0 },
    ],
  })
  soap = await Product.create({ name: "Fake soap", slug: "s", sku: "S", price: 90, stock: 3, company: company._id, image: "/s.jpg" })
})

function signIn(email: string | null) {
  vi.mocked(getServerSession).mockResolvedValue((email ? { user: { email } } : null) as any)
}
const ctx = (slug = "r") => ({ params: Promise.resolve({ slug }) })
const req = (method: string, body?: any) => new NextRequest("http://localhost/x", { method, body: body && JSON.stringify(body) })
const base = () => ({ name: "R", slug: "r", products: [String(wash._id), String(soap._id)] })
const save = (productOptions?: any) => list.POST(req("POST", { ...base(), ...(productOptions ? { productOptions } : {}) }))
const shown = async () => (await (await one.GET(req("GET"), ctx())).json()).ritual
const choose = async (sizeIndex: number) => {
  expect((await save([{ product: String(wash._id), sizeIndex }])).status).toBe(201)
  return (await shown()).products[0].ritualSize
}

describe("the chosen size on the ritual page", () => {
  it("not chosen: nothing is added, as before", async () => {
    await save()
    const ritual = await shown()
    expect(ritual).not.toHaveProperty("productOptions")
    for (const p of ritual.products) {
      expect(p).not.toHaveProperty("ritualSize")
      expect(p).not.toHaveProperty("ritualImage")
    }
    expect(await mongoose.connection.db!.collection("rituals").findOne({ slug: "r" })).not.toHaveProperty("productOptions")
  })

  it("chosen: that size at its current price", async () => {
    expect(await choose(1)).toMatchObject({ available: true, size: { size: "250ml", price: 400, discountPrice: 360, sku: "W2", stock: 5 } })
  })

  it("a pack keeps its own price, even in a flash sale", async () => {
    await FlashSale.create({ name: "F", discountPercent: 50, products: [wash._id], isActive: true, startsAt: new Date(Date.now() - 1e4), endsAt: new Date(Date.now() + 1e6) })
    expect(await choose(4)).toMatchObject({ available: true, flashSale: null, size: { size: "Pack of 2 (100ml)", price: 400, discountPrice: 330 } })
  })

  it("a single size takes the flash sale price", async () => {
    await FlashSale.create({ name: "F", discountPercent: 50, products: [wash._id], isActive: true, startsAt: new Date(Date.now() - 1e4), endsAt: new Date(Date.now() + 1e6) })
    expect(await choose(1)).toMatchObject({ available: true, flashSale: { discountPercent: 50 }, size: { discountPrice: 200 } })
  })

  it("hidden or out of stock: unavailable, still the same size", async () => {
    expect(await choose(2)).toMatchObject({ available: false, size: { size: "50ml" } })
    await Ritual.deleteMany({})
    expect(await choose(3)).toMatchObject({ available: false, size: { size: "500ml" } })
  })

  it("a size that no longer matches is unavailable, never replaced by another", async () => {
    await choose(1)
    await Ritual.updateOne({ slug: "r" }, { $set: { "productOptions.0.sizeId": new mongoose.Types.ObjectId() } })
    expect((await shown()).products[0].ritualSize).toEqual({ available: false })
    await Ritual.updateOne({ slug: "r" }, { $set: { "productOptions.0.sizeIndex": 40 } })
    expect((await shown()).products[0].ritualSize).toEqual({ available: false })
  })
})

describe("the ritual image", () => {
  it("is only on the ritual; the product keeps its own images", async () => {
    await save([{ product: String(soap._id), sizeIndex: null, image: "/uploads/r.jpg" }])
    const p = (await shown()).products[1]
    expect(p).toMatchObject({ ritualImage: "/uploads/r.jpg", image: "/s.jpg" })
    expect(p).not.toHaveProperty("ritualSize")
    expect((await Product.findById(soap._id))!.image).toBe("/s.jpg")
    expect((await Product.findById(wash._id))!.images).toEqual(["/w.jpg"])
  })
})

describe("saving", () => {
  it("an update that doesn't mention the options keeps them; choosing nothing clears them", async () => {
    await choose(1)
    expect((await one.PUT(req("PUT", { ...base(), name: "Renamed" }), ctx())).status).toBe(200)
    expect(await shown()).toMatchObject({ name: "Renamed", products: [{ ritualSize: { size: { size: "250ml" } } }, {}] })
    await one.PUT(req("PUT", { ...base(), productOptions: [{ product: String(wash._id), sizeIndex: null, image: "" }] }), ctx())
    expect((await shown()).products[0]).not.toHaveProperty("ritualSize")
  })

  it("refuses bad options and saves nothing", async () => {
    const id = String(wash._id)
    for (const bad of [
      "x", [null], [{ product: "nope" }], [{ product: String(new mongoose.Types.ObjectId()), sizeIndex: 0 }],
      [{ product: id, sizeIndex: 99 }], [{ product: id, sizeIndex: -1 }], [{ product: id, sizeIndex: 1.5 }], [{ product: id, sizeIndex: "1" }],
      [{ product: id, image: "javascript:alert(1)" }], [{ product: id, image: { $ne: 1 } }], [{ product: id, sizeIndex: 0 }, { product: id, sizeIndex: 1 }],
      [{ product: String(soap._id), sizeIndex: 0 }],
    ]) expect((await save(bad)).status, JSON.stringify(bad)).toBe(400)
    expect((await list.POST(req("POST", { ...base(), products: [{ $ne: null }] }))).status).toBe(400)
    expect(await Ritual.countDocuments()).toBe(0)
  })

  it("only admins can create, change, hide or delete a ritual", async () => {
    await save()
    for (const who of [null, "c@fake.test"]) {
      signIn(who)
      expect((await list.POST(req("POST", { ...base(), slug: "r2" }))).status).toBe(401)
      expect((await one.PUT(req("PUT", { ...base(), name: "X" }), ctx())).status).toBe(401)
      expect((await one.PATCH(req("PATCH", { isActive: false }), ctx())).status).toBe(401)
      expect((await one.DELETE(req("DELETE"), ctx())).status).toBe(401)
      expect((await one.GET(req("GET"), ctx())).status).toBe(200)
    }
    expect(await Ritual.findOne({ slug: "r" }).lean()).toMatchObject({ name: "R", isActive: true })
  })
})
