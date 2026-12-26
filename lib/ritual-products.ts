// lib/ritual-products.ts
//
// Per-product choices inside a ritual: which size or pack it uses, and an
// image for that ritual's card. Saved in Ritual.productOptions, one entry per
// product that has a choice; a product without an entry works as it always
// has (the shopper picks a size on the card, cheapest first).
//
// A size is remembered by its position in product.sizes, which never changes
// (saved sizes are only hidden, never moved or deleted: lib/product-packs.ts),
// plus its _id as a safety check. If the two ever disagree the product shows as
// unavailable; another size is never used instead.

import { resolveCurrentPrice, type PriceableProduct } from "./pricing"
import type { FlashSaleInfo } from "./flashSale"
import { isHiddenSize } from "./product-packs"
import { isSiteOrHttpsUrl } from "./safe-url"

export interface RitualProductOption {
  product: string
  sizeIndex?: number
  sizeId?: string
  image?: string
}

/** The chosen size as the ritual page shows it, priced on the server. */
export interface RitualSizeChoice {
  available: boolean
  /** Absent only when the saved size can't be found any more */
  size?: {
    size: string
    unit: "ml" | "l" | "g" | "kg"
    quantity: number
    price: number
    discountPrice?: number
    stock: number
    sku?: string
  }
  flashSale?: FlashSaleInfo | null
}

type SizeRow = NonNullable<RitualSizeChoice["size"]> & { _id?: unknown; hidden?: boolean | null; packOf?: number | null }

export type OptionsResult = { ok: true; options: RitualProductOption[] } | { ok: false; error: string }

const OBJECT_ID = /^[a-f0-9]{24}$/i

/**
 * Checks the productOptions of a ritual being saved. `products` are the
 * ritual's products as saved in the database; entries that choose nothing are
 * dropped. A hidden or out-of-stock size may be chosen: the form warns and the
 * page shows it as unavailable.
 */
export function parseRitualOptions(
  raw: unknown,
  products: { _id: unknown; name?: string; sizes?: { _id?: unknown }[] | null }[],
): OptionsResult {
  if (!Array.isArray(raw)) return { ok: false, error: "Product options must be a list." }
  const byId = new Map(products.map((p) => [String(p._id), p]))
  const seen = new Set<string>()
  const options: RitualProductOption[] = []

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return { ok: false, error: "Invalid product option." }
    const { product: id, sizeIndex, image } = entry as Record<string, unknown>
    if (typeof id !== "string" || !OBJECT_ID.test(id)) return { ok: false, error: "Invalid product option." }
    const product = byId.get(id)
    if (!product) return { ok: false, error: "A size or image was sent for a product that isn't in this ritual." }
    if (seen.has(id)) return { ok: false, error: "A product has two sets of options." }
    seen.add(id)

    const option: RitualProductOption = { product: id }
    if (sizeIndex !== undefined && sizeIndex !== null) {
      const size = typeof sizeIndex === "number" && Number.isInteger(sizeIndex) && sizeIndex >= 0 ? product.sizes?.[sizeIndex] : undefined
      if (!size) return { ok: false, error: `${product.name ?? "A product"}: the chosen size doesn't exist.` }
      option.sizeIndex = sizeIndex as number
      if (size._id) option.sizeId = String(size._id)
    }
    if (image !== undefined && image !== null && image !== "") {
      const url = typeof image === "string" ? image.trim() : image
      if (!isSiteOrHttpsUrl(url)) {
        return { ok: false, error: `${product.name ?? "A product"}: the ritual image must be an uploaded image or an https:// address.` }
      }
      option.image = url
    }
    if (option.sizeIndex !== undefined || option.image) options.push(option)
  }
  return { ok: true, options }
}

/** The saved size, or null when it can't be found with certainty. */
export function findChosenSize<T extends { _id?: unknown }>(
  sizes: T[] | null | undefined,
  option: { sizeIndex?: number | null; sizeId?: unknown },
): T | null {
  if (option.sizeIndex === undefined || option.sizeIndex === null) return null
  const size = sizes?.[option.sizeIndex]
  if (!size) return null
  if (option.sizeId && size._id && String(option.sizeId) !== String(size._id)) return null
  return size
}

/**
 * Adds each product's ritual choices for the ritual page:
 * `ritualSize` (only when a size was chosen) and `ritualImage`.
 * Products without choices come back exactly as they were.
 */
export function applyRitualOptions<P extends PriceableProduct & { sizes?: any[] | null }>(
  products: P[],
  options: { product: unknown; sizeIndex?: number | null; sizeId?: unknown; image?: string | null }[] | null | undefined,
  flashSaleMap: Map<string, FlashSaleInfo>,
): (P & { ritualSize?: RitualSizeChoice; ritualImage?: string })[] {
  const byProduct = new Map((options ?? []).map((o) => [String(o.product), o]))
  return products.map((product) => {
    const option = byProduct.get(String(product._id))
    if (!option) return product
    const out: P & { ritualSize?: RitualSizeChoice; ritualImage?: string } = { ...product }
    if (option.image) out.ritualImage = option.image
    if (option.sizeIndex !== undefined && option.sizeIndex !== null) {
      const row = findChosenSize(product.sizes as SizeRow[] | undefined, option)
      if (!row) {
        out.ritualSize = { available: false }
      } else {
        const { price, discountPrice, flashSale } = resolveCurrentPrice(product, flashSaleMap, row)
        const { size, unit, quantity, stock, sku } = row
        out.ritualSize = {
          available: !isHiddenSize(row) && stock > 0,
          size: { size, unit, quantity, price, discountPrice, stock, sku },
          flashSale,
        }
      }
    }
    return out
  })
}

/** An error message when `products` isn't a list of product ids; undefined is fine. */
export function invalidProducts(products: unknown): string | null {
  if (products === undefined || products === null) return null
  return Array.isArray(products) && products.every((id) => typeof id === "string" && OBJECT_ID.test(id))
    ? null
    : "Invalid product list."
}
