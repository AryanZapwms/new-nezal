// lib/product-banner.ts
//
// The optional banner on a product page, below the quantity and buy buttons.
// Set per product in the add/edit forms (components/admin/product-banner-field)
// and drawn by components/product-banner.tsx. Products without one have no
// `banner` field at all.

import { isSiteOrHttpsUrl } from "@/lib/safe-url"

export interface ProductBannerData {
  enabled?: boolean
  image?: string
  mobileImage?: string
  alt?: string
  link?: string
}

export const BANNER_ALT_MAX = 200
/** Shape and recommended upload size. The page crops to these shapes. */
export const BANNER_DESKTOP_SIZE = "1200 × 400 px"
export const BANNER_MOBILE_SIZE = "800 × 400 px"

/** The banner to show, or null when it's off or has no image. */
export function visibleBanner(banner: ProductBannerData | null | undefined): (ProductBannerData & { image: string }) | null {
  return banner?.enabled === true && banner.image ? { ...banner, image: banner.image } : null
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "")

/** Checks a banner. Used by the forms before saving and by the server. */
export function bannerError(raw: ProductBannerData): string | null {
  const image = text(raw.image)
  const mobileImage = text(raw.mobileImage)
  const alt = text(raw.alt)
  const link = text(raw.link)
  if (image && !isSiteOrHttpsUrl(image)) return "Banner: the desktop image must be an uploaded image or an https:// address."
  if (mobileImage && !isSiteOrHttpsUrl(mobileImage)) return "Banner: the mobile image must be an uploaded image or an https:// address."
  if (link && !isSiteOrHttpsUrl(link)) return "Banner: the link must start with / (a page on this site) or https://."
  if (alt.length > BANNER_ALT_MAX) return `Banner: the description can be at most ${BANNER_ALT_MAX} characters.`
  if (raw.enabled) {
    if (!image) return "Banner: add a desktop image, or turn the banner off."
    if (!alt) return "Banner: describe the image, for people who can't see it."
  }
  return null
}

export type BannerUpdate =
  | { ok: true; set: { banner?: ProductBannerData }; unset: string[] }
  | { ok: false; error: string }

/**
 * Validates the banner in an add/edit request. null = the request doesn't
 * mention the banner, so the saved one stays as it is. An empty banner that is
 * off removes the field.
 */
export function parseBannerInput(body: Record<string, unknown> | null | undefined): BannerUpdate | null {
  if (!body || !Object.prototype.hasOwnProperty.call(body, "banner")) return null
  const raw = body.banner
  if (raw === null) return { ok: true, set: {}, unset: ["banner"] }
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Banner: invalid data." }

  const input = raw as Record<string, unknown>
  for (const key of ["image", "mobileImage", "alt", "link"]) {
    if (input[key] !== undefined && input[key] !== null && typeof input[key] !== "string") {
      return { ok: false, error: "Banner: invalid data." }
    }
  }
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    return { ok: false, error: "Banner: invalid data." }
  }

  const error = bannerError(input as ProductBannerData)
  if (error) return { ok: false, error }

  const banner: ProductBannerData = { enabled: input.enabled === true }
  for (const key of ["image", "mobileImage", "alt", "link"] as const) {
    const value = text(input[key])
    if (value) banner[key] = value
  }
  if (!banner.enabled && Object.keys(banner).length === 1) return { ok: true, set: {}, unset: ["banner"] }
  return { ok: true, set: { banner }, unset: [] }
}
