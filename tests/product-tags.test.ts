// Product tags (lib/product-tags.ts): the Automatic rule, server validation,
// admin-only saves, edits that don't reset the tag, the data reaching product
// cards and the product page, and the Shiprocket sync left as it was.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest"
import { Company } from "@/lib/models/company"
import { Category } from "@/lib/models/category"
import { Product } from "@/lib/models/product"
import { User } from "@/lib/models/user"
import { connectTestDb, disconnectTestDb } from "./setup-db"
import {
  CUSTOM_TAG_MAX_LENGTH,
  PRESET_TAG_IDS,
  TAG_STYLES,
  parseTagInput,
  resolveProductTag,
  tagChoiceOf,
} from "@/lib/product-tags"
import { mapProductToShiprocket } from "@/lib/shiprocket-mapper"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
vi.mock("@/lib/shiprocket-webhooks", () => ({ notifyProductWebhook: vi.fn(async () => true) }))
import { getServerSession } from "next-auth"
import { notifyProductWebhook } from "@/lib/shiprocket-webhooks"

let PUT: typeof import("@/app/api/products/[id]/route").PUT
let POST: typeof import("@/app/api/products/route").POST
let listProducts: typeof import("@/lib/product-listing").listProducts
let getProductDetail: typeof import("@/lib/product-detail").getProductDetail

let companyId: string
let categoryId: string

beforeAll(async () => {
  await connectTestDb()
  ;({ PUT } = await import("@/app/api/products/[id]/route"))
  ;({ POST } = await import("@/app/api/products/route"))
  ;({ listProducts } = await import("@/lib/product-listing"))
  ;({ getProductDetail } = await import("@/lib/product-detail"))
})

afterAll(async () => {
  await disconnectTestDb()
})

beforeEach(async () => {
  await Promise.all([Product.deleteMany({}), Company.deleteMany({}), Category.deleteMany({}), User.deleteMany({})])
  // Admin routes look the caller up in the database
  await User.create({ email: "admin@x.test", name: "Admin", role: "admin" })
  const company = await Company.create({ name: "Nezal", slug: "nezal", isActive: true })
  const category = await Category.create({ name: "Face Care", slug: "face-care", company: company._id, isActive: true })
  companyId = String(company._id)
  categoryId = String(category._id)
  vi.mocked(getServerSession).mockReset()
  vi.mocked(notifyProductWebhook).mockClear()
})

const asAdmin = () => vi.mocked(getServerSession).mockResolvedValue({ user: { email: "admin@x.test", role: "admin" } } as any)
const asCustomer = () => vi.mocked(getServerSession).mockResolvedValue({ user: { email: "c@x.test", role: "user" } } as any)
const signedOut = () => vi.mocked(getServerSession).mockResolvedValue(null as any)

/** The body the edit form sends (every field), plus overrides */
function formBody(overrides: Record<string, unknown> = {}) {
  return {
    name: "Fake Neem Face Wash", slug: "fake-neem-face-wash", description: "Fake.",
    price: 299, image: "/products/neem-tulsi-facewash.jpg", images: ["/products/neem-tulsi-facewash.jpg"],
    category: categoryId, company: companyId, stock: 10, sku: "FAKE-1",
    isActive: true, isBestSeller: false, sizes: [], results: [], usage: "",
    ...overrides,
  }
}

async function seedProduct(extra: Record<string, unknown> = {}) {
  // Inserted directly, the way existing products look: no tag fields at all
  const { insertedId } = await Product.collection.insertOne({
    name: "Fake Neem Face Wash", slug: "fake-neem-face-wash", description: "Fake.", price: 299,
    image: "/products/neem-tulsi-facewash.jpg", images: ["/products/neem-tulsi-facewash.jpg"],
    company: (await Company.findById(companyId))!._id, category: (await Category.findById(categoryId))!._id,
    stock: 10, sku: "FAKE-1", isActive: true, isBestSeller: false, sizes: [], numericId: 501,
    createdAt: new Date(), updatedAt: new Date(), ...extra,
  })
  return String(insertedId)
}

const put = (id: string, body: unknown) =>
  PUT(new Request(`http://localhost/api/products/${id}`, { method: "PUT", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  })
const post = (body: unknown) => POST(new Request("http://localhost/api/products", { method: "POST", body: JSON.stringify(body) }))
const raw = async (id: string): Promise<any> => Product.collection.findOne({ _id: (await Product.findById(id))!._id })

// ── Rules ──────────────────────────────────────────────────────────────────

describe("resolveProductTag", () => {
  it("Automatic (nothing saved) shows Bestseller only when isBestSeller is ticked", () => {
    expect(resolveProductTag({ isBestSeller: true })).toMatchObject({ label: "Bestseller", automatic: true })
    expect(resolveProductTag({ isBestSeller: false })).toBeNull()
    expect(resolveProductTag({})).toBeNull()
    expect(resolveProductTag({ productTag: "auto", isBestSeller: true })?.label).toBe("Bestseller")
  })

  it("None hides the tag even for a best seller", () => {
    expect(resolveProductTag({ productTag: "none", isBestSeller: true })).toBeNull()
  })

  it("each preset shows its own label, whatever isBestSeller says", () => {
    for (const id of PRESET_TAG_IDS) {
      expect(resolveProductTag({ productTag: id, isBestSeller: false })).toMatchObject({ label: TAG_STYLES[id].label, automatic: false })
    }
  })

  it("Custom shows the text in the chosen style", () => {
    const t = resolveProductTag({ productTag: "custom", productTagText: "Monsoon Special", productTagStyle: "trending" })
    expect(t).toMatchObject({ label: "Monsoon Special", style: TAG_STYLES.trending })
  })

  it("an unknown saved value shows nothing", () => {
    expect(resolveProductTag({ productTag: "free-gift", isBestSeller: true })).toBeNull()
  })

  it("the form reads Automatic for products saved before tags existed", () => {
    expect(tagChoiceOf({ isBestSeller: true })).toBe("auto")
    expect(tagChoiceOf({ productTag: "top-rated" })).toBe("top-rated")
  })
})

describe("tag colours", () => {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  }
  it("every style has text contrast of at least 4.5:1", () => {
    for (const [id, s] of Object.entries(TAG_STYLES)) {
      const [a, b] = [lum(s.bg), lum(s.fg)].sort((x, y) => y - x)
      const ratio = (a + 0.05) / (b + 0.05)
      expect(ratio, `${id} contrast ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe("parseTagInput", () => {
  it("returns null when the request doesn't mention the tag", () => {
    expect(parseTagInput({ name: "x" })).toBeNull()
  })
  it("refuses unknown tags, empty or too-long custom text, and bad styles", () => {
    expect(parseTagInput({ productTag: "free-gift" })).toMatchObject({ ok: false })
    expect(parseTagInput({ productTag: 5 })).toMatchObject({ ok: false })
    expect(parseTagInput({ productTag: "custom", productTagText: "  ", productTagStyle: "trending" })).toMatchObject({ ok: false })
    expect(parseTagInput({ productTag: "custom", productTagText: "x".repeat(CUSTOM_TAG_MAX_LENGTH + 1), productTagStyle: "trending" })).toMatchObject({ ok: false })
    expect(parseTagInput({ productTag: "custom", productTagText: "Fine", productTagStyle: "purple" })).toMatchObject({ ok: false })
  })
  it("accepts exactly 20 characters and trims spaces", () => {
    expect(parseTagInput({ productTag: "custom", productTagText: `  ${"y".repeat(20)}  `, productTagStyle: "top-rated" })).toEqual({
      ok: true, set: { productTag: "custom", productTagText: "y".repeat(20), productTagStyle: "top-rated" }, unset: [],
    })
  })
})

// ── API ────────────────────────────────────────────────────────────────────

describe("PUT /api/products/[id] — product tag", () => {
  it("refuses non-admins and signed-out requests without changing anything", async () => {
    const id = await seedProduct()
    asCustomer()
    expect((await put(id, formBody({ productTag: "trending" }))).status).toBe(403)
    signedOut()
    expect((await put(id, formBody({ productTag: "trending" }))).status).toBe(403)
    expect((await raw(id)).productTag).toBeUndefined()
    expect(notifyProductWebhook).not.toHaveBeenCalled()
  })

  it("refuses an invalid tag or too-long custom text with 400 and writes nothing", async () => {
    const id = await seedProduct()
    asAdmin()
    const before = await raw(id)
    for (const bad of [
      { productTag: "free-gift" },
      { productTag: "custom", productTagText: "x".repeat(21), productTagStyle: "trending" },
      { productTag: "custom", productTagText: "", productTagStyle: "trending" },
      { productTag: "custom", productTagText: "Okay", productTagStyle: "neon" },
    ]) {
      const res = await put(id, formBody({ ...bad, name: "Changed name" }))
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBeTruthy()
    }
    expect(await raw(id)).toEqual(before) // not even the name changed
    expect(notifyProductWebhook).not.toHaveBeenCalled()
  })

  it("saves a preset, keeps it when another field is edited, and clears it back to Automatic", async () => {
    const id = await seedProduct()
    asAdmin()
    expect((await put(id, formBody({ productTag: "customer-favourite" }))).status).toBe(200)
    expect(await raw(id)).toMatchObject({ productTag: "customer-favourite" })

    // The edit form re-sends the loaded tag with every save
    expect((await put(id, formBody({ name: "Renamed", productTag: "customer-favourite" }))).status).toBe(200)
    // Any other caller that doesn't send the tag at all leaves it alone
    expect((await put(id, formBody({ stock: 42 }))).status).toBe(200)
    const doc = await raw(id)
    expect(doc).toMatchObject({ productTag: "customer-favourite", stock: 42 })

    expect((await put(id, formBody({ productTag: "auto" }))).status).toBe(200)
    const cleared = await raw(id)
    expect(cleared.productTag).toBeUndefined()
    expect(cleared.productTagText).toBeUndefined()
    expect(cleared.productTagStyle).toBeUndefined()
  })

  it("saves a custom tag, and switching to a preset removes the custom text", async () => {
    const id = await seedProduct()
    asAdmin()
    await put(id, formBody({ productTag: "custom", productTagText: "Monsoon Special", productTagStyle: "new-launch" }))
    expect(await raw(id)).toMatchObject({ productTag: "custom", productTagText: "Monsoon Special", productTagStyle: "new-launch" })
    await put(id, formBody({ productTag: "none" }))
    const doc = await raw(id)
    expect(doc.productTag).toBe("none")
    expect(doc.productTagText).toBeUndefined()
    expect(doc.productTagStyle).toBeUndefined()
  })

  it("still notifies Shiprocket once per save, with the same payload as before", async () => {
    const id = await seedProduct()
    asAdmin()
    await put(id, formBody({ productTag: "trending" }))
    expect(notifyProductWebhook).toHaveBeenCalledTimes(1)

    const sent = vi.mocked(notifyProductWebhook).mock.calls[0][0]
    const { productTag, productTagText, productTagStyle, ...withoutTag } = sent as any
    expect(productTag).toBe("trending")
    expect(mapProductToShiprocket(sent, new Map())).toEqual(mapProductToShiprocket(withoutTag, new Map()))
  })
})

describe("POST /api/products — product tag", () => {
  it("creates with a tag, refuses an invalid one without creating anything, and refuses non-admins", async () => {
    asAdmin()
    const res = await post(formBody({ slug: "a", productTag: "custom", productTagText: "Gift Pick", productTagStyle: "customer-pick" }))
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ productTag: "custom", productTagText: "Gift Pick", productTagStyle: "customer-pick" })

    expect((await post(formBody({ slug: "b", productTag: "custom", productTagText: "x".repeat(25), productTagStyle: "trending" }))).status).toBe(400)
    asCustomer()
    expect((await post(formBody({ slug: "c", productTag: "trending" }))).status).toBe(403)
    expect(await Product.countDocuments()).toBe(1)
  })

  it("creates without tag fields when the form says Automatic", async () => {
    asAdmin()
    const res = await post(formBody({ slug: "d", productTag: "auto", isBestSeller: true }))
    const doc: any = await Product.collection.findOne({ slug: "d" })
    expect(res.status).toBe(201)
    expect(doc.productTag).toBeUndefined()
    expect(doc.isBestSeller).toBe(true)
  })
})

describe("tag data reaches the product page and product cards", () => {
  it("listing and detail carry the tag fields; untagged products resolve as before", async () => {
    const tagged = await seedProduct({ productTag: "top-rated", slug: "t", numericId: 601 })
    const legacyBest = await seedProduct({ isBestSeller: true, slug: "l", numericId: 602, name: "Legacy" })

    const { products } = await listProducts({ company: "nezal", page: 1, limit: 12 })
    const byId = Object.fromEntries(products.map((p: any) => [String(p._id), p]))
    expect(resolveProductTag(byId[tagged])?.label).toBe("Top Rated")
    expect(resolveProductTag(byId[legacyBest])).toMatchObject({ label: "Bestseller", automatic: true })

    const detail = await getProductDetail(tagged)
    expect(detail?.productTag).toBe("top-rated")
  })
})
