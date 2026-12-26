// The /shop filters: skin concern, skin type, soap collection and price, alone
// and with search, category, sort and paging. Fake data, in-memory database.
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { NextRequest } from "next/server"
import { Company } from "@/lib/models/company"
import { Category } from "@/lib/models/category"
import { Concern } from "@/lib/models/concern"
import { FlashSale } from "@/lib/models/flashsale"
import { Product } from "@/lib/models/product"
import { concernSlugs, matchesSkinType, parseShopFilters } from "@/lib/shop-filters"
import { connectTestDb, disconnectTestDb } from "./setup-db"

async function api(query: string) {
  const { GET } = await import("@/app/api/products/route")
  const res = await GET(new NextRequest(`http://localhost/api/products?${query}`))
  const body = await res.json()
  return { status: res.status, body, names: (body.products ?? []).map((p: any) => p.name), total: body.pagination?.total }
}

beforeAll(async () => {
  await connectTestDb()
  const company = await Company.create({ name: "Fake", slug: "fake" })
  const face = await Category.create({ name: "Face", slug: "face-care", company: company._id })
  const base = { company: company._id, stock: 5 }
  const size = (price: number, extra = {}) => ({ size: `${price}g`, unit: "g", quantity: price, price, stock: 5, ...extra })
  const [wash, , cream, , flash] = await Product.create([
    { ...base, name: "Neem Wash", slug: "a", sku: "A", price: 300, category: face._id, skinTypes: ["Oily skin", "Combination"], sortOrder: 1 },
    // Sold from 400: the hidden 50 and the pack at 90 don't count
    { ...base, name: "Neem Oil", slug: "b", sku: "B", price: 999, skinTypes: ["Non-oily", "DRY"], sortOrder: 2,
      sizes: [size(500), size(400), size(50, { hidden: true }), size(1000, { packOf: 2, packBaseIndex: 1, discountPrice: 90 })] },
    { ...base, name: "Rose Cream", slug: "c", sku: "C", price: 1000, salePercentage: 60, discountPrice: 400, category: face._id, skinTypes: ["All skin types"], sortOrder: 3 },
    { ...base, name: "Rock Soap", slug: "d", sku: "D", price: 150, collectionSlug: "rock-soap", concerns: ["Dullness"], sortOrder: 4 },
    { ...base, name: "Flash Soap", slug: "e", sku: "E", price: 800, collectionSlug: "rock-soap", sortOrder: 5 },
    { ...base, name: "Inactive Soap", slug: "f", sku: "F", price: 150, collectionSlug: "rock-soap", skinTypes: ["Dry"], isActive: false },
  ])
  await Concern.create([
    { label: "Acne", slug: "acne", products: [wash._id, cream._id] },
    // The database slug differs from the filter's "dullness"
    { label: "Dull skin", slug: "dull-tired-skin", products: [cream._id] },
    { label: "Dandruff", slug: "dandruff", products: [wash._id], isActive: false },
  ])
  await FlashSale.create({ name: "F", discountPercent: 75, products: [flash._id], isActive: true, startsAt: new Date(Date.now() - 1e4), endsAt: new Date(Date.now() + 1e6) })
})
afterAll(disconnectTestDb)

describe("each filter alone", () => {
  it("skin concern: the concern's own product list", async () => {
    expect((await api("concern=acne")).names).toEqual(["Neem Wash", "Rose Cream"])
  })
  it("skin concern: a different database slug, and the product's own concerns", async () => {
    expect((await api("concern=dullness")).names).toEqual(["Rose Cream", "Rock Soap"])
  })
  it("skin concern: one turned off, or with no products, finds nothing", async () => {
    expect((await api("concern=dandruff")).total).toBe(0)
    expect((await api("concern=open-pores")).total).toBe(0)
  })
  it("skin type: free text, any case, and 'all skin types'", async () => {
    expect((await api("skinType=oily")).names).toEqual(["Neem Wash", "Rose Cream"])
    expect((await api("skinType=dry")).names).toEqual(["Neem Oil", "Rose Cream"])
    expect((await api("skinType=all")).names).toEqual(["Rose Cream"])
  })
  it("soap collection", async () => {
    expect((await api("collectionSlug=rock-soap")).names).toEqual(["Rock Soap", "Flash Soap"])
    expect((await api("collectionSlug=chip-soap")).total).toBe(0)
  })
  it("price: the current selling price, sales, flash sales and sizes included", async () => {
    expect((await api("minPrice=400&maxPrice=400")).names).toEqual(["Neem Oil", "Rose Cream"])
    expect((await api("maxPrice=200")).names).toEqual(["Rock Soap", "Flash Soap"])
    expect((await api("minPrice=401")).total).toBe(0)
  })
})

describe("together", () => {
  it("with each other, category and search", async () => {
    expect((await api("concern=acne&skinType=oily&maxPrice=350")).names).toEqual(["Neem Wash"])
    expect((await api("category=face-care&minPrice=350")).names).toEqual(["Rose Cream"])
    expect((await api("search=neem&skinType=oily")).names).toEqual(["Neem Wash"])
    expect((await api("search=neem&concern=dullness")).total).toBe(0)
  })
  it("price sort follows the selling price, with and without search", async () => {
    expect((await api("sort=price_asc")).names).toEqual(["Rock Soap", "Flash Soap", "Neem Wash", "Neem Oil", "Rose Cream"])
    expect((await api("sort=price_desc")).names.slice(-1)).toEqual(["Rock Soap"])
    expect((await api("search=soap&sort=price_desc")).names).toEqual(["Flash Soap", "Rock Soap"])
  })
  it("paging counts only what matches", async () => {
    const p1 = await api("minPrice=100&sort=price_asc&limit=2&page=1")
    const p3 = await api("minPrice=100&sort=price_asc&limit=2&page=3")
    expect(p1.body.pagination).toEqual({ total: 5, page: 1, limit: 2, pages: 3 })
    expect([p1.names, p3.names]).toEqual([["Rock Soap", "Flash Soap"], ["Rose Cream"]])
  })
  it("no filters: every active product, in the saved order", async () => {
    expect((await api("")).names).toEqual(["Neem Wash", "Neem Oil", "Rose Cream", "Rock Soap", "Flash Soap"])
  })
  it("results carry the same fields as before", async () => {
    const [plain, filtered] = [await api("search=wash"), await api("concern=acne")]
    expect(filtered.body.products[0]).toEqual(plain.body.products[0])
    expect(filtered.body.products[0]).not.toHaveProperty("skinTypes")
  })
})

describe("checking the request", () => {
  it.each(["minPrice=abc", "minPrice=-1", "maxPrice=Infinity", "concern=a%24b", "skinType=.*", "collectionSlug=a%20b"])("refuses %s", async (q) => {
    expect((await api(q)).status).toBe(400)
  })
  it("empty values mean no filter", () => {
    expect(parseShopFilters(new URLSearchParams("concern=&minPrice="))).toEqual({ ok: true, filters: {} })
  })
  it("skin type words and concern slugs", () => {
    expect(matchesSkinType(["Normal to Dry"], "dry")).toBe(true)
    expect(matchesSkinType(["Dryness-prone"], "dry")).toBe(false)
    expect(matchesSkinType(undefined, "dry")).toBe(false)
    expect(concernSlugs("sensitive-skin")).toEqual(["sensitive-skin", "ensitive-skin-care"])
    expect(concernSlugs("constructor")).toEqual(["constructor"])
  })
})
