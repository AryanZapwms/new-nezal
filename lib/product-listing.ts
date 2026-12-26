// lib/product-listing.ts
//
// The product listing query behind GET /api/products, plus the category
// lookup behind GET /api/categories. The shop pages (/shop, /shop/[company],
// /shop/[company]/[category]) call these on the server to render their first
// page; the API routes call the same functions for every later page/filter
// change, so server and client results can't drift apart.

import { cache } from "react"
import mongoose from "mongoose"
import Fuse from "fuse.js"
import { connectDB } from "@/lib/db"
import { Product } from "@/lib/models/product"
import { Company } from "@/lib/models/company"
import { Category } from "@/lib/models/category"
import { Concern } from "@/lib/models/concern"
import { getActiveFlashSaleMap, applyFlashSaleToList } from "@/lib/flashSale"
import { concernSlugs, hasConcernTag, matchesSkinType, sellingPrice, type ShopFilters } from "@/lib/shop-filters"

// Simple in-memory cache for listing responses (per server process), shared
// by the API route and the server-rendered shop pages.
const apiCache = new Map<string, { data: any; timestamp: number }>()
const CACHE_TTL = process.env.NODE_ENV === "development" ? 0 : 1000 * 60 * 2 // 2 minutes

function getCacheKey(params: Record<string, string>) {
  return JSON.stringify(params)
}

function getCachedResponse(key: string) {
  const cached = apiCache.get(key)
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.data
  }
  return null
}

function setCachedResponse(key: string, data: any) {
  // Filters and search make many different keys; don't let them pile up
  if (apiCache.size >= 500) apiCache.clear()
  apiCache.set(key, { data, timestamp: Date.now() })
}

function getSortStage(sort: string): Record<string, 1 | -1> {
  switch (sort) {
    case "price_asc":
      return { price: 1 }
    case "price_desc":
      return { price: -1 }
    case "name_asc":
      return { name: 1 }
    case "newest":
      return { createdAt: -1 }
    case "manual":
    default:
      // Falls back to createdAt for any products that share the same
      // (default) sortOrder, so nothing on the live site changes until
      // an admin actually drags something — at that point sortOrder
      // values diverge and take precedence.
      return { sortOrder: 1, createdAt: -1 }
  }
}

const LIST_FIELDS =
  "name slug price discountPrice salePercentage image images stock sizes company category isActive createdAt isBestSeller productTag productTagText productTagStyle rating reviewCount"

export interface ListProductsParams {
  company?: string | null
  category?: string | null
  search?: string
  page?: number
  limit?: number
  exclude?: string | null
  sort?: string
  /** Only ever true for an authenticated admin — the API route checks that. */
  includeInactive?: boolean
  /** The /shop filters, already checked by parseShopFilters (lib/shop-filters.ts) */
  filters?: ShopFilters
}

export interface ProductListing {
  products: any[]
  pagination: { total: number; page: number; limit: number; pages: number }
}

export async function listProducts({
  company = null,
  category = null,
  search = "",
  page = 1,
  limit = 12,
  exclude = null,
  sort = "manual",
  includeInactive = false,
  filters = {},
}: ListProductsParams): Promise<ProductListing> {
  await connectDB()

  const cacheKey = getCacheKey({ company, category, search, page, limit, exclude, sort, includeInactive: String(includeInactive), filters } as any)
  // Admin lists (includeInactive) are always read fresh: they show live stock
  const cachedResponse = includeInactive ? null : getCachedResponse(cacheKey)
  if (cachedResponse) {
    return cachedResponse
  }

  const query: any = includeInactive ? {} : { isActive: true }

  const [companyDoc, categoryDoc] = await Promise.all([
    company ? Company.findOne({ slug: company, isActive: true }).select("_id") : null,
    category ? Category.findOne({ slug: category, isActive: true }).select("_id parent") : null,
  ])

  if (companyDoc) {
    query.company = companyDoc._id
  }

  if (categoryDoc) {
    if (!categoryDoc.parent) {
      const subCategories = await Category.find({
        parent: categoryDoc._id,
        isActive: true,
      }).select("_id")
      const categoryIds = [
        categoryDoc._id,
        ...subCategories.map((sub) => sub._id),
      ]
      query.category = { $in: categoryIds }
    } else {
      query.category = categoryDoc._id
    }
  }

  if (exclude) {
    const excludeIds = exclude
      .split(",")
      .map((s) => s.trim())
      .filter((s) => mongoose.Types.ObjectId.isValid(s))
    if (excludeIds.length) {
      query._id = { $nin: excludeIds }
    }
  }

  if (filters.collectionSlug) query.collectionSlug = filters.collectionSlug

  const skip = (page - 1) * limit
  const flashSaleMap = await getActiveFlashSaleMap()

  // Matched here rather than by the database: these need the concern lists,
  // free-text skin types or the current selling price (lib/shop-filters.ts)
  const { concern, skinType, minPrice, maxPrice } = filters
  const sortByPrice = sort === "price_asc" || sort === "price_desc"
  const needsAll = !!(search || concern || skinType || sortByPrice || minPrice !== undefined || maxPrice !== undefined)

  let products: any[]
  let total: number

  if (needsAll) {
    let matches: any[] = await Product.find(query)
      .populate("company", "name slug")
      .populate("category", "name slug")
      .select(`${LIST_FIELDS} concerns skinTypes`)
      .sort(search ? { createdAt: -1 } : getSortStage(sort))
      .lean()

    if (concern) {
      const slugs = concernSlugs(concern)
      const docs = await Concern.find({ slug: { $in: slugs }, isActive: true }).select("products").lean()
      const picked = new Set((docs as any[]).flatMap((c) => (c.products ?? []).map(String)))
      matches = matches.filter((p) => picked.has(String(p._id)) || hasConcernTag(p.concerns, slugs))
    }
    if (skinType) matches = matches.filter((p) => matchesSkinType(p.skinTypes, skinType))
    if (minPrice !== undefined || maxPrice !== undefined) {
      matches = matches.filter((p) => {
        const price = sellingPrice(p, flashSaleMap)
        return price >= (minPrice ?? 0) && price <= (maxPrice ?? Infinity)
      })
    }

    if (search) {
      // Typo-tolerant search: let Fuse.js rank what's left by closeness, so
      // "sleo vera" still finds "Aloe Vera".
      const fuse = new Fuse(matches, {
        keys: [
          { name: "name", weight: 0.7 },
          { name: "company.name", weight: 0.3 },
        ],
        threshold: 0.4, // 0 = exact only, 1 = match almost anything
        ignoreLocation: true, // typo can be anywhere in the word, not just start
        minMatchCharLength: 2,
      })
      matches = fuse.search(search).map((r) => r.item)
      if (sort === "name_asc") matches.sort((x, y) => x.name.localeCompare(y.name))
      if (sort === "newest") matches.sort((x, y) => new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime())
    }

    if (sortByPrice) {
      const direction = sort === "price_asc" ? 1 : -1
      const prices = new Map(matches.map((p) => [p, sellingPrice(p, flashSaleMap)]))
      matches.sort((x, y) => direction * (prices.get(x)! - prices.get(y)!))
    }

    total = matches.length
    products = matches.slice(skip, skip + limit).map(({ concerns, skinTypes, ...p }) => p)
  } else {
    ;[products, total] = await Promise.all([
      Product.find(query)
        .populate("company", "name slug")
        .populate("category", "name slug")
        .select(LIST_FIELDS)
        .skip(skip)
        .limit(limit)
        .sort(getSortStage(sort))
        .lean(),
      Product.countDocuments(query),
    ])
  }

  // ── Merge in flash-sale pricing so every listing (shop, search, home, etc.)
  //    reflects an active sale automatically ──────────────────────────────
  const productsWithSales = applyFlashSaleToList(products, flashSaleMap)

  const responseData = {
    products: productsWithSales,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  }

  // Note: flash sales are time-boxed to the minute, so caching this for
  // the full 2-minute TTL is fine — worst case a sale's start/end is off
  // by up to CACHE_TTL. If that's too loose, drop the cache write when
  // flashSaleMap.size > 0, or shorten CACHE_TTL.
  if (!includeInactive) setCachedResponse(cacheKey, responseData)

  return responseData
}

/** Active brands for the /shop Brand filter (same order as GET /api/companies). */
export async function getActiveCompanies() {
  await connectDB()
  return Company.find({ isActive: true }).sort({ position: 1, name: 1 }).select("_id name slug").lean()
}

/**
 * An active brand by slug. Wrapped in cache() so generateMetadata
 * (app/shop/[company]/layout.tsx) and the page share one query per request.
 */
export const getActiveCompanyBySlug = cache(async (slug: string) => {
  await connectDB()
  return Company.findOne({ slug, isActive: true }).lean<any>()
})

/**
 * Categories as GET /api/categories returns them: active ones (or all, for
 * `all`), optionally scoped to a company by id or slug, newest first.
 */
export async function findCategories({ company, all = false }: { company?: string | null; all?: boolean }) {
  await connectDB()

  let query: any = { isActive: true }

  if (company) {
    if (mongoose.Types.ObjectId.isValid(company)) {
      query.company = company
    } else {
      const companyDoc = await Company.findOne({ slug: company })
      if (companyDoc) query.company = companyDoc._id
    }
  }

  if (all) {
    query = {}
  }

  return Category.find(query)
    .populate("company", "name slug")
    .populate("parent", "name slug _id")
    .sort({ createdAt: -1 })
    .lean()
}

/** Main categories with their subCategories nested (GET /api/categories' default shape). */
export function toCategoryTree(categories: any[]) {
  const mainCategories = categories.filter((cat: any) => !cat.parent)
  const subCategories = categories.filter((cat: any) => cat.parent)

  return mainCategories.map((main: any) => ({
    ...main,
    subCategories: subCategories.filter(
      (sub: any) =>
        sub.parent &&
        sub.parent._id.toString() === main._id.toString()
    ),
  }))
}

/** The category page's heading/breadcrumb data: a main category or a subcategory, by slug. */
export async function findCompanyCategory(company: string, categorySlug: string) {
  const tree = toCategoryTree(await findCategories({ company }))
  for (const mainCat of tree) {
    if (mainCat.slug === categorySlug) return mainCat
    const sub = mainCat.subCategories?.find((s: any) => s.slug === categorySlug)
    if (sub) return sub
  }
  return null
}
