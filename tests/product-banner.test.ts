// The product page banner: what may be saved (lib/product-banner.ts), who may
// save it, and that saving another field never loses it.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"
import { NextRequest } from "next/server"
import mongoose from "mongoose"
import { bannerError, parseBannerInput, visibleBanner } from "@/lib/product-banner"
import { isSiteOrHttpsUrl } from "@/lib/safe-url"
import { Product } from "@/lib/models/product"
import { Company } from "@/lib/models/company"
import { User } from "@/lib/models/user"
import { connectTestDb, disconnectTestDb } from "./setup-db"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
vi.mock("@/lib/shiprocket-webhooks", () => ({ notifyProductWebhook: vi.fn(async () => true) }))
vi.mock("@/lib/bunny", () => ({ isBunnyUrl: () => true, bunnyPathFromUrl: (u: string) => u, deleteFromBunny: vi.fn(async () => {}) }))
import { getServerSession } from "next-auth"
import { deleteFromBunny } from "@/lib/bunny"

const GOOD = { enabled: true, image: "https://cdn.fake.test/b.jpg", mobileImage: "/uploads/m.jpg", alt: "Fake offer", link: "/shop" }

describe("addresses", () => {
  it.each(["/shop", "/shop/nezal?x=1#y", "https://example.test/a"])("allows %s", (u) => {
    expect(isSiteOrHttpsUrl(u)).toBe(true)
  })
  it.each([
    "http://example.test", "javascript:alert(1)", "data:text/html,x", "//evil.test", "/\\evil.test", "/\t/evil.test",
    "https:evil.test", "https://user:pass@evil.test", "https://", "shop", " /shop", "", null, 5,
  ])("refuses %j", (u) => {
    expect(isSiteOrHttpsUrl(u)).toBe(false)
  })
})

describe("visibleBanner", () => {
  it("shows only when on and with an image", () => {
    expect(visibleBanner(GOOD)?.image).toBe(GOOD.image)
    expect(visibleBanner({ ...GOOD, enabled: false })).toBeNull()
    expect(visibleBanner({ ...GOOD, image: "" })).toBeNull()
    expect(visibleBanner(undefined)).toBeNull()
  })
})

describe("parseBannerInput", () => {
  it("ignores a request that doesn't mention it", () => expect(parseBannerInput({ name: "x" })).toBeNull())
  it("keeps a good banner, without empty fields", () => {
    expect(parseBannerInput({ banner: { ...GOOD, mobileImage: "", link: " " } })).toEqual({
      ok: true, set: { banner: { enabled: true, image: GOOD.image, alt: GOOD.alt } }, unset: [],
    })
  })
  it("an empty banner that is off removes the field", () => {
    expect(parseBannerInput({ banner: { enabled: false, image: "", mobileImage: "", alt: "", link: "" } })).toEqual({ ok: true, set: {}, unset: ["banner"] })
  })
  it("needs an image and a description when on, but not when off", () => {
    expect(bannerError({ ...GOOD, image: "" })).toMatch(/desktop image/)
    expect(bannerError({ ...GOOD, alt: " " })).toMatch(/describe/)
    expect(bannerError({ enabled: false, image: GOOD.image })).toBeNull()
  })
  it.each([[], "x", { enabled: "yes" }, { image: { $ne: 1 } }, { ...GOOD, link: "javascript:alert(1)" }, { ...GOOD, image: "http://x.test/a.jpg" }, { ...GOOD, alt: "x".repeat(201) }])(
    "refuses %j", (banner) => expect(parseBannerInput({ banner })).toMatchObject({ ok: false }))
})

describe("saving", () => {
  let company: any
  let body: any
  beforeAll(async () => {
    await connectTestDb()
    company = await Company.create({ name: "Fake", slug: "fake" })
    // isAdmin() reads the role from the database, not from the session
    await User.create({ name: "Fake Admin", email: "a@fake.test", password: "x", role: "admin" })
  })
  afterAll(disconnectTestDb)
  beforeEach(async () => {
    await Product.deleteMany({})
    vi.mocked(getServerSession).mockResolvedValue({ user: { email: "a@fake.test", role: "admin" } } as any)
    body = { name: "Fake wash", slug: "fake-wash", price: 100, sku: "F1", stock: 3, company: String(company._id), images: ["/a.jpg"] }
  })

  const put = async (id: unknown, data: any) => {
    const { PUT } = await import("@/app/api/products/[id]/route")
    return PUT(new Request("http://localhost/x", { method: "PUT", body: JSON.stringify(data) }), { params: Promise.resolve({ id: String(id) }) })
  }
  const post = async (data: any) => {
    const { POST } = await import("@/app/api/products/route")
    return POST(new Request("http://localhost/x", { method: "POST", body: JSON.stringify(data) }))
  }
  const raw = (id: unknown) => mongoose.connection.db!.collection("products").findOne({ _id: new mongoose.Types.ObjectId(String(id)) })

  it("saves on create, survives an edit to another field, and can be removed", async () => {
    const created = await (await post({ ...body, banner: GOOD })).json()
    expect((await raw(created._id))!.banner).toEqual(GOOD)

    expect((await put(created._id, { ...body, name: "Renamed" })).status).toBe(200)
    expect(await raw(created._id)).toMatchObject({ name: "Renamed", banner: GOOD })

    expect((await put(created._id, { ...body, banner: { ...GOOD, enabled: false } })).status).toBe(200)
    expect((await raw(created._id))!.banner).toEqual({ ...GOOD, enabled: false })

    await put(created._id, { ...body, banner: null })
    expect(await raw(created._id)).not.toHaveProperty("banner")
  })

  it("a product saved without a banner gets no banner field", async () => {
    const created = await (await post(body)).json()
    expect(await raw(created._id)).not.toHaveProperty("banner")
    await put(created._id, { ...body, banner: { enabled: false, image: "", mobileImage: "", alt: "", link: "" } })
    expect(await raw(created._id)).not.toHaveProperty("banner")
  })

  it("a bad link saves nothing", async () => {
    expect((await post({ ...body, banner: { ...GOOD, link: "//evil.test" } })).status).toBe(400)
    expect(await Product.countDocuments()).toBe(0)
    const created = await (await post({ ...body, banner: GOOD })).json()
    expect((await put(created._id, { ...body, name: "Changed", banner: { ...GOOD, link: "javascript:alert(1)" } })).status).toBe(400)
    expect(await raw(created._id)).toMatchObject({ name: "Fake wash", banner: GOOD })
  })

  it("only admins can save", async () => {
    vi.mocked(getServerSession).mockResolvedValue({ user: { email: "c@fake.test", role: "user" } } as any)
    expect((await post({ ...body, banner: GOOD })).status).toBe(403)
    expect(await Product.countDocuments()).toBe(0)
  })

  it("a banner image in use can't be deleted from Images", async () => {
    await post({ ...body, banner: GOOD })
    const { DELETE } = await import("@/app/api/admin/images/delete/route")
    const del = (path: string) => DELETE(new NextRequest("http://localhost/x", { method: "DELETE", body: JSON.stringify({ path }) }))
    expect((await del(GOOD.image)).status).toBe(400)
    expect(deleteFromBunny).not.toHaveBeenCalled()
    expect((await del("https://cdn.fake.test/unused.jpg")).status).toBe(200)
  })
})
