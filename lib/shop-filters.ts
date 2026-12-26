// lib/shop-filters.ts
//
// The /shop filters that need more than a plain database query: skin concern,
// skin type, soap collection and price. Used by lib/product-listing.ts.
//
// Where the information lives:
//  - Skin concern: the products picked for a concern in /admin/concerns, plus
//    the product's own `concerns` field (no admin form writes that one).
//  - Skin type: "Skin Types" in the product form, free text ("Dry", "Oily skin").
//  - Soap collection: the product's collection (/admin/collections, Products).
//  - Price: the current selling price from lib/pricing.ts (sellingPrice).

import { CONCERN_DB_SLUG_BY_TEMPLATE } from "./concern-slug-aliases.mjs"
import type { FlashSaleInfo } from "./flashSale"
import { resolveCurrentPrice, type PriceableProduct, type PriceableSize } from "./pricing"
import { shopperSizes } from "./product-packs"

export interface ShopFilters {
  concern?: string
  skinType?: string
  collectionSlug?: string
  minPrice?: number
  maxPrice?: number
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_PRICE = 10_000_000

/** Reads and checks the filters in a request. An unusable value is an error, never ignored. */
export function parseShopFilters(params: URLSearchParams): { ok: true; filters: ShopFilters } | { ok: false; error: string } {
  const filters: ShopFilters = {}
  for (const key of ["concern", "skinType", "collectionSlug"] as const) {
    const value = params.get(key)?.trim().toLowerCase()
    if (!value) continue
    if (value.length > 100 || !SLUG.test(value)) return { ok: false, error: `Invalid ${key}` }
    filters[key] = value
  }
  for (const key of ["minPrice", "maxPrice"] as const) {
    const value = params.get(key)?.trim()
    if (!value) continue
    const n = Number(value)
    if (!Number.isFinite(n) || n < 0 || n > MAX_PRICE) return { ok: false, error: `Invalid ${key}` }
    filters[key] = n
  }
  return { ok: true, filters }
}

const slugOf = (text: unknown) =>
  typeof text === "string" ? text.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") : ""

/** Every slug a concern goes by: the filter's, and the database's when it differs. */
export function concernSlugs(concern: string): string[] {
  const dbSlug = Object.hasOwn(CONCERN_DB_SLUG_BY_TEMPLATE, concern) ? CONCERN_DB_SLUG_BY_TEMPLATE[concern] : undefined
  return dbSlug ? [concern, dbSlug] : [concern]
}

export function hasConcernTag(concerns: unknown[] | null | undefined, slugs: string[]): boolean {
  return (concerns ?? []).some((c) => slugs.includes(slugOf(c)))
}

/**
 * True when the product's skin types name this one. "All skin types" covers
 * every type; the "all" filter finds only products marked for all types.
 */
export function matchesSkinType(skinTypes: unknown[] | null | undefined, wanted: string): boolean {
  return (skinTypes ?? []).some((value) => {
    const words = slugOf(value).split("-")
    // "Non-oily" doesn't mean oily
    if (words.includes("non") || words.includes("not")) return false
    return words.includes(wanted) || words.includes("all")
  })
}

/**
 * What the product sells for right now, sales and flash sales included: its
 * cheapest single size shoppers can pick (the one a shop card opens on), or
 * its own price when it has no sizes.
 */
export function sellingPrice(
  product: PriceableProduct & { sizes?: PriceableSize[] | null },
  flashSaleMap: Map<string, FlashSaleInfo>,
): number {
  const sizes = shopperSizes(product.sizes)
  const priceOf = (size?: PriceableSize) => {
    const { price, discountPrice } = resolveCurrentPrice(product, flashSaleMap, size)
    return discountPrice ?? price
  }
  return sizes.length ? Math.min(...sizes.map(priceOf)) : priceOf()
}
