// lib/product-packs.ts
//
// Packs ("Pack of 2 (300ml)") are extra entries at the END of a product's
// sizes[], linked to a single ("base") size by its position. Being ordinary
// sizes, they flow through every checkout, the Shiprocket catalogue, the
// order webhook, stock, emails and admin orders exactly like the existing
// "3+1" sizes. What makes an entry a pack is `packOf` (2-10).
//
// Shiprocket identifies a size by its POSITION in sizes[]
// (lib/shiprocket-mapper.ts computeVariantId), so a saved size or pack is
// never deleted or moved: it is hidden instead (`hidden: true`). Hidden sizes
// can't be bought anywhere and stay in the Shiprocket catalogue with stock 0.
//
// The server is the source of truth for pack names and prices:
// prepareSizesForSave() recomputes every pack from its base size on each save,
// so the product page, cart, checkouts, catalogue and orders all read the same
// stored price (the pack's discountPrice). Packs keep that price during a
// flash sale (lib/pricing.ts).
//
// Used by the server (product routes) and the admin form (live preview), so it
// must stay free of server-only imports.

export const PACK_MIN = 2
export const PACK_MAX = 10
export const PACK_LABEL_MAX = 20
export const PACK_OFFER_MAX = 40
export const PACK_PERCENT_MAX = 90

export type PackPricing = "percent" | "price"

/** The fields a size entry may carry (singles and packs). */
export interface SizeLike {
  _id?: unknown
  size?: string
  unit?: string
  quantity?: number
  price?: number
  discountPrice?: number | null
  stock?: number
  sku?: string
  weight?: number | null
  length?: number | null
  breadth?: number | null
  height?: number | null
  hidden?: boolean
  packOf?: number | null
  packBaseIndex?: number | null
  packPricing?: PackPricing | null
  packPercentOff?: number | null
  packLabel?: string | null
  packOffer?: string | null
}

export function isPackSize(size: { packOf?: number | null } | null | undefined): boolean {
  return typeof size?.packOf === "number" && size.packOf >= PACK_MIN
}

/** The flags the helpers below read; any size shape with them works. */
export interface PackFlags {
  hidden?: boolean | null
  packOf?: number | null
  packBaseIndex?: number | null
}

export function isHiddenSize(size: { hidden?: boolean | null } | null | undefined): boolean {
  return size?.hidden === true
}

export function packName(packOf: number, baseLabel: string): string {
  return `Pack of ${packOf} (${baseLabel})`
}

/** Final price for a % off pack: full price less the %, to the nearest rupee. */
export function packPriceFromPercent(fullPrice: number, percentOff: number): number {
  return Math.round(fullPrice * (1 - percentOff / 100))
}

/** The single sizes shoppers can pick: not packs, not hidden. Keeps each size's index. */
export function shopperSizesWithIndex<T extends object>(sizes: T[] | null | undefined): { size: T; index: number }[] {
  return (sizes ?? [])
    .map((size, index) => ({ size, index }))
    .filter(({ size }) => !isPackSize(size as PackFlags) && !isHiddenSize(size as PackFlags))
}

/** The single sizes shoppers can pick (product cards, size selector, wishlist). */
export function shopperSizes<T extends object>(sizes: T[] | null | undefined): T[] {
  return shopperSizesWithIndex(sizes).map(({ size }) => size)
}

/** Visible packs built on the size at baseIndex, in the order they were added. */
export function visiblePacksFor<T extends object>(sizes: T[] | null | undefined, baseIndex: number): T[] {
  return (sizes ?? []).filter((s) => {
    const flags = s as PackFlags
    return isPackSize(flags) && !isHiddenSize(flags) && flags.packBaseIndex === baseIndex
  })
}

// ── Pack cards (product page and the admin preview) ──────────────────────

/** One card: "Pack of 1" (the single size itself) or a pack. */
export interface PackOption<T> {
  size: T
  /** Position in sizes[] */
  index: number
  packOf: number
  name: string
  label?: string
  offer?: string
  /** Full price: the single's full price, or quantity x the single's full price */
  fullPrice: number
  /** What the customer pays */
  finalPrice: number
  outOfStock: boolean
}

type CardSize = PackFlags & {
  size?: string
  price?: number
  stock?: number
  packLabel?: string | null
  packOffer?: string | null
}

/**
 * The cards shown for the single size at baseIndex: "Pack of 1", then its
 * visible packs. A pack is left out when it doesn't cost less than buying
 * that many singles right now (for example during a flash sale on the
 * single). `priceOf` returns a size's full and payable price the way the
 * page prices it (lib/pricing.ts rules).
 */
export function buildPackOptions<T extends object>(
  sizes: T[] | null | undefined,
  baseIndex: number,
  priceOf: (size: T) => { price: number; payable: number }
): PackOption<T>[] {
  const list = sizes ?? []
  const base = list[baseIndex]
  if (!base || isPackSize(base as CardSize)) return []
  const b = base as CardSize
  const single = priceOf(base)
  const options: PackOption<T>[] = [
    {
      size: base,
      index: baseIndex,
      packOf: 1,
      name: packName(1, b.size ?? ""),
      fullPrice: single.price,
      finalPrice: single.payable,
      outOfStock: (b.stock ?? 0) <= 0,
    },
  ]
  list.forEach((size, index) => {
    const s = size as CardSize
    if (!isPackSize(s) || isHiddenSize(s) || s.packBaseIndex !== baseIndex) return
    const { price, payable } = priceOf(size)
    if (!(payable < (s.packOf as number) * single.payable)) return
    options.push({
      size,
      index,
      packOf: s.packOf as number,
      name: s.size ?? "",
      label: s.packLabel || undefined,
      offer: s.packOffer || undefined,
      fullPrice: price,
      finalPrice: payable,
      outOfStock: (s.stock ?? 0) <= 0,
    })
  })
  return options
}

export function percentOffOf(fullPrice: number, finalPrice: number): number {
  return fullPrice > 0 && finalPrice < fullPrice ? Math.round(((fullPrice - finalPrice) / fullPrice) * 100) : 0
}

// ── Admin form helpers ────────────────────────────────────────────────────

/** Weight to prefill for a pack: quantity x the base size's weight (or the product's). */
export function defaultPackWeight(packOf: number, baseWeight: number | null | undefined): number | undefined {
  if (!baseWeight || baseWeight <= 0) return undefined
  return Math.round(packOf * baseWeight * 1000) / 1000
}

/**
 * Removes a size that has NOT been saved yet (saved ones are hidden instead).
 * Refuses when a pack is built on it; moves later packs' base positions down.
 */
export function removeUnsavedSize<T extends object>(
  sizes: T[],
  index: number
): { ok: true; sizes: T[] } | { ok: false; error: string } {
  const target = sizes[index] as (PackFlags & { _id?: unknown; size?: string }) | undefined
  if (!target) return { ok: false, error: "That size no longer exists." }
  if (target._id) return { ok: false, error: "Saved sizes and packs can't be removed. Hide them instead." }
  if (sizes.some((s) => isPackSize(s as PackFlags) && (s as PackFlags).packBaseIndex === index)) {
    return { ok: false, error: `Remove the packs built on "${target.size}" first.` }
  }
  const next = sizes
    .filter((_, i) => i !== index)
    .map((s) => {
      const flags = s as PackFlags
      return isPackSize(flags) && (flags.packBaseIndex as number) > index
        ? { ...s, packBaseIndex: (flags.packBaseIndex as number) - 1 }
        : s
    })
  return { ok: true, sizes: next }
}

// ── Saving ────────────────────────────────────────────────────────────────

export type PrepareSizesResult = { ok: true; sizes: SizeLike[] } | { ok: false; error: string }

const PACK_FIELDS = ["packOf", "packBaseIndex", "packPricing", "packPercentOff", "packLabel", "packOffer"] as const

function idOf(size: SizeLike | null | undefined): string | null {
  const id = size?._id
  if (id === undefined || id === null || id === "") return null
  return String(id)
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : ""
}

/**
 * Checks and normalises the sizes[] an admin is saving.
 *
 * - `existing` is the product's saved sizes ([] when creating). Every saved
 *   size must come back at the same position with the same _id: nothing saved
 *   can be deleted or reordered (Shiprocket ids depend on the position). New
 *   sizes may only be appended.
 * - A saved pack stays the same pack (same base and quantity), and a saved
 *   single can't turn into a pack or the other way round.
 * - Packs are rebuilt from their base size: name, unit, amount, full price
 *   (quantity x base full price) and final price (% off, or the admin's final
 *   price, which must stay below the full price).
 * - At least one single size must stay visible.
 *
 * Single sizes are otherwise passed through as before.
 */
export function prepareSizesForSave(incomingRaw: unknown, existing: SizeLike[]): PrepareSizesResult {
  if (!Array.isArray(incomingRaw)) return { ok: false, error: "Sizes must be a list." }
  const incoming = incomingRaw as SizeLike[]

  // ── Saved sizes: same _id at the same position ──
  if (incoming.length < existing.length) {
    return { ok: false, error: "Saved sizes and packs can't be deleted. Hide them instead." }
  }
  const savedIds = new Set(existing.map(idOf).filter(Boolean) as string[])
  for (let i = 0; i < incoming.length; i++) {
    const id = idOf(incoming[i])
    if (i < existing.length) {
      if (id !== idOf(existing[i])) {
        return { ok: false, error: "Saved sizes and packs can't be deleted or reordered. Hide them instead." }
      }
    } else if (id && savedIds.has(id)) {
      return { ok: false, error: "Saved sizes and packs can't be deleted or reordered. Hide them instead." }
    }
  }

  const out: SizeLike[] = []
  for (let i = 0; i < incoming.length; i++) {
    const raw = incoming[i] ?? {}
    const saved = i < existing.length ? existing[i] : null
    const wantsPack = num(raw.packOf) !== null

    if (saved && isPackSize(saved) !== wantsPack) {
      return {
        ok: false,
        error: `"${saved.size}" is already saved as a ${isPackSize(saved) ? "pack" : "single size"} and can't be changed into a ${wantsPack ? "pack" : "single size"}. Hide it and add a new one.`,
      }
    }

    const hidden = raw.hidden === true

    if (!wantsPack) {
      const single: SizeLike = { ...raw, hidden }
      for (const key of PACK_FIELDS) delete (single as Record<string, unknown>)[key]
      out.push(single)
      continue
    }

    // ── Pack ──
    const packOf = num(raw.packOf)
    if (packOf === null || !Number.isInteger(packOf) || packOf < PACK_MIN || packOf > PACK_MAX) {
      return { ok: false, error: `Pack quantity must be a whole number from ${PACK_MIN} to ${PACK_MAX}.` }
    }
    const baseIndex = num(raw.packBaseIndex)
    if (baseIndex === null || !Number.isInteger(baseIndex) || baseIndex < 0 || baseIndex >= i) {
      return { ok: false, error: "Each pack needs a base size that was added before it." }
    }
    const base = out[baseIndex]
    if (!base || isPackSize(base)) {
      return { ok: false, error: "A pack's base size must be a single size, not another pack." }
    }
    if (saved && (saved.packOf !== packOf || saved.packBaseIndex !== baseIndex)) {
      return {
        ok: false,
        error: `"${saved.size}" is already saved, so its base size and quantity can't change. Hide it and add a new pack.`,
      }
    }
    const baseLabel = text(base.size)
    const basePrice = num(base.price)
    if (!baseLabel || basePrice === null || basePrice <= 0) {
      return { ok: false, error: "A pack's base size needs a name and a price above ₹0." }
    }
    if (!hidden && isHiddenSize(base)) {
      return { ok: false, error: `"${packName(packOf, baseLabel)}" is visible but its base size "${baseLabel}" is hidden. Hide the pack too.` }
    }

    const name = packName(packOf, baseLabel)
    const fullPrice = basePrice * packOf
    const pricing = raw.packPricing
    let finalPrice: number
    let percentOff: number | null = null
    if (pricing === "percent") {
      const pct = num(raw.packPercentOff)
      if (pct === null || pct <= 0 || pct > PACK_PERCENT_MAX) {
        return { ok: false, error: `${name}: % off must be above 0 and at most ${PACK_PERCENT_MAX}.` }
      }
      percentOff = pct
      finalPrice = packPriceFromPercent(fullPrice, pct)
    } else if (pricing === "price") {
      const price = num(raw.discountPrice)
      if (price === null || price <= 0) {
        return { ok: false, error: `${name}: enter a final price above ₹0.` }
      }
      finalPrice = Math.round(price)
    } else {
      return { ok: false, error: `${name}: choose % off or a final price.` }
    }
    if (!(finalPrice > 0) || finalPrice >= fullPrice) {
      return {
        ok: false,
        error: `${name}: the final price ₹${finalPrice} must be below the full price ₹${fullPrice} (${packOf} × ₹${basePrice}).`,
      }
    }

    const label = text(raw.packLabel)
    if (label.length > PACK_LABEL_MAX) {
      return { ok: false, error: `${name}: the label can be at most ${PACK_LABEL_MAX} characters.` }
    }
    const offer = text(raw.packOffer)
    if (offer.length > PACK_OFFER_MAX) {
      return { ok: false, error: `${name}: the offer text can be at most ${PACK_OFFER_MAX} characters.` }
    }
    const sku = text(raw.sku)
    if (!sku) return { ok: false, error: `${name}: a SKU is required.` }
    const weight = num(raw.weight)
    if (weight === null || weight <= 0) return { ok: false, error: `${name}: a weight above 0 kg is required.` }
    const stock = num(raw.stock) ?? 0
    if (!Number.isInteger(stock) || stock < 0) return { ok: false, error: `${name}: stock must be a whole number, 0 or more.` }
    const box: Partial<SizeLike> = {}
    for (const key of ["length", "breadth", "height"] as const) {
      const v = num(raw[key])
      if (v !== null && v <= 0) return { ok: false, error: `${name}: ${key} must be above 0.` }
      box[key] = v ?? undefined
    }

    out.push({
      ...(idOf(raw) ? { _id: raw._id } : {}),
      size: name,
      unit: base.unit,
      quantity: (num(base.quantity) ?? 0) * packOf,
      price: fullPrice,
      discountPrice: finalPrice,
      stock,
      sku,
      weight,
      ...box,
      hidden,
      packOf,
      packBaseIndex: baseIndex,
      packPricing: pricing,
      packPercentOff: percentOff ?? undefined,
      packLabel: label || undefined,
      packOffer: offer || undefined,
    })
  }

  // ── Names: a pack name must not clash with any other size's name ──
  const names = new Map<string, number>()
  for (const s of out) {
    const key = text(s.size).toLowerCase()
    names.set(key, (names.get(key) ?? 0) + 1)
  }
  for (const s of out) {
    if (isPackSize(s) && (names.get(text(s.size).toLowerCase()) ?? 0) > 1) {
      return { ok: false, error: `There are two sizes named "${s.size}". Each pack must have its own base size and quantity.` }
    }
  }

  // ── At least one visible single size ──
  if (out.length > 0 && shopperSizes(out).length === 0) {
    return { ok: false, error: "At least one single size must stay visible." }
  }

  return { ok: true, sizes: out }
}
