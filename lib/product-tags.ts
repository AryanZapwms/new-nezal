// lib/product-tags.ts
//
// Product tags: the small label in the top-right corner of a product's image
// (product page and every product card). One place for the labels, colours
// and the rules; components/product-tag-label.tsx draws them.
//
// Stored on the product as three optional fields (lib/models/product.ts):
//   productTag       "none" | "custom" | one of PRESET_TAG_IDS
//   productTagText   custom label text (only for "custom")
//   productTagStyle  one of PRESET_TAG_IDS (only for "custom")
// A product without productTag is "Automatic": it shows "Bestseller" when the
// existing isBestSeller box is ticked and nothing otherwise — exactly what it
// showed before tags existed. Nothing is migrated.

export const PRESET_TAG_IDS = [
  "bestseller",
  "customer-favourite",
  "most-loved",
  "trusted-choice",
  "top-rated",
  "customer-pick",
  "new-launch",
  "trending",
  "limited-edition",
] as const

export type PresetTagId = (typeof PRESET_TAG_IDS)[number]
export type StoredTagValue = "none" | "custom" | PresetTagId
/** What the admin form offers: Automatic is "no value saved". */
export type TagChoice = "auto" | StoredTagValue

export const CUSTOM_TAG_MAX_LENGTH = 20

export type TagIcon =
  | "crown"
  | "heart"
  | "heart-handshake"
  | "shield"
  | "star"
  | "thumbs-up"
  | "sparkles"
  | "trending"
  | "gem"

export interface TagStyle {
  label: string
  /** Solid background, so the label reads on any photo */
  bg: string
  /** Text and icon colour; every pair has a contrast ratio of at least 4.5:1 */
  fg: string
  icon: TagIcon
}

export const TAG_STYLES: Record<PresetTagId, TagStyle> = {
  bestseller: { label: "Bestseller", bg: "#1a3a2a", fg: "#e8cf9e", icon: "crown" },
  "customer-favourite": { label: "Customer Favourite", bg: "#166534", fg: "#ffffff", icon: "heart-handshake" },
  "most-loved": { label: "Most Loved", bg: "#fbbf24", fg: "#422006", icon: "heart" },
  "trusted-choice": { label: "Trusted Choice", bg: "#1d4ed8", fg: "#ffffff", icon: "shield" },
  "top-rated": { label: "Top Rated", bg: "#6d28d9", fg: "#ffffff", icon: "star" },
  "customer-pick": { label: "Customer Pick", bg: "#be185d", fg: "#ffffff", icon: "thumbs-up" },
  "new-launch": { label: "New Launch", bg: "#0f766e", fg: "#ffffff", icon: "sparkles" },
  trending: { label: "Trending", bg: "#c2410c", fg: "#ffffff", icon: "trending" },
  "limited-edition": { label: "Limited Edition", bg: "#991b1b", fg: "#ffffff", icon: "gem" },
}

/** Admin dropdown, in display order */
export const TAG_CHOICES: { value: TagChoice; label: string }[] = [
  { value: "auto", label: "Automatic (Bestseller when “Best Seller” is ticked)" },
  { value: "none", label: "None" },
  ...PRESET_TAG_IDS.map((id) => ({ value: id as TagChoice, label: TAG_STYLES[id].label })),
  { value: "custom", label: "Custom" },
]

export interface ProductTagFields {
  productTag?: string | null
  productTagText?: string | null
  productTagStyle?: string | null
  isBestSeller?: boolean | null
}

export interface ResolvedTag {
  label: string
  style: TagStyle
  /** true when the label comes from Automatic (no tag saved) */
  automatic: boolean
}

export function isPresetTag(value: unknown): value is PresetTagId {
  return typeof value === "string" && (PRESET_TAG_IDS as readonly string[]).includes(value)
}

/** The label a product shows, or null for none. */
export function resolveProductTag(p: ProductTagFields | null | undefined): ResolvedTag | null {
  if (!p) return null
  const tag = p.productTag
  if (tag == null || tag === "" || tag === "auto") {
    return p.isBestSeller ? { label: TAG_STYLES.bestseller.label, style: TAG_STYLES.bestseller, automatic: true } : null
  }
  if (tag === "none") return null
  if (tag === "custom") {
    const text = typeof p.productTagText === "string" ? p.productTagText.trim() : ""
    if (!text) return null
    const style = isPresetTag(p.productTagStyle) ? TAG_STYLES[p.productTagStyle] : TAG_STYLES.bestseller
    return { label: text.slice(0, CUSTOM_TAG_MAX_LENGTH), style, automatic: false }
  }
  if (isPresetTag(tag)) return { label: TAG_STYLES[tag].label, style: TAG_STYLES[tag], automatic: false }
  return null // unknown value saved somehow: show nothing rather than guess
}

/** The form's current choice for a saved product. */
export function tagChoiceOf(p: ProductTagFields | null | undefined): TagChoice {
  const tag = p?.productTag
  if (tag === "none" || tag === "custom" || isPresetTag(tag)) return tag
  return "auto"
}

export type TagUpdate =
  | { ok: true; set: Record<string, string>; unset: string[] }
  | { ok: false; error: string }

/**
 * Validates the tag fields of an admin create/update request.
 * Returns null when the request carries no productTag key at all, so an
 * update that doesn't mention the tag leaves the saved tag alone.
 */
export function parseTagInput(body: Record<string, unknown> | null | undefined): TagUpdate | null {
  if (!body || !Object.prototype.hasOwnProperty.call(body, "productTag")) return null
  const tag = body.productTag
  if (tag === "auto" || tag === null || tag === "") {
    return { ok: true, set: {}, unset: ["productTag", "productTagText", "productTagStyle"] }
  }
  if (tag === "none" || isPresetTag(tag)) {
    return { ok: true, set: { productTag: tag }, unset: ["productTagText", "productTagStyle"] }
  }
  if (tag === "custom") {
    const rawText = body.productTagText
    if (typeof rawText !== "string" || !rawText.trim()) {
      return { ok: false, error: "Enter the custom tag text." }
    }
    const text = rawText.trim().replace(/\s+/g, " ")
    if (text.length > CUSTOM_TAG_MAX_LENGTH) {
      return { ok: false, error: `Custom tag text can be at most ${CUSTOM_TAG_MAX_LENGTH} characters.` }
    }
    if (!isPresetTag(body.productTagStyle)) {
      return { ok: false, error: "Choose a style for the custom tag." }
    }
    return { ok: true, set: { productTag: "custom", productTagText: text, productTagStyle: body.productTagStyle }, unset: [] }
  }
  return { ok: false, error: "Unknown product tag." }
}
