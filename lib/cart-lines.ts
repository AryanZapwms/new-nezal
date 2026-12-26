// lib/cart-lines.ts
//
// Comparing cart contents line by line (product + size). Shared by the browser
// cart (lib/store/cart-sync.ts) and the server cart (lib/cart-server.ts), so
// both agree on what is left of a cart once an order has been placed.

export interface CartLine {
  product: string
  size?: string | null
  quantity: number
}

// Browser items hold `productId`; server items hold `product` (an id or a document)
type LineLike = {
  productId?: string
  product?: any
  size?: string | null
  selectedSize?: { size?: string | null } | null
  quantity?: number
}

export function lineKey(item: LineLike): string {
  const product = String(item.productId ?? item.product?._id ?? item.product)
  return `${product}|${item.selectedSize?.size ?? item.size ?? ""}`
}

export function toCartLines(items: LineLike[] | null | undefined): CartLine[] {
  return (items ?? []).map((item) => ({
    product: String(item.productId ?? item.product?._id ?? item.product),
    size: item.selectedSize?.size ?? item.size ?? null,
    quantity: Number(item.quantity) || 0,
  }))
}

function quantities(items: LineLike[]): Map<string, number> {
  const byKey = new Map<string, number>()
  for (const item of items) byKey.set(lineKey(item), (byKey.get(lineKey(item)) ?? 0) + (Number(item.quantity) || 0))
  return byKey
}

/** What's left of `items` once `ordered` is taken out. */
export function withoutLines<T extends LineLike>(items: T[], ordered: LineLike[]): T[] {
  const toRemove = quantities(ordered)
  const left: T[] = []
  for (const item of items) {
    const key = lineKey(item)
    const quantity = Number(item.quantity) || 0
    const removed = Math.min(quantity, toRemove.get(key) ?? 0)
    toRemove.set(key, (toRemove.get(key) ?? 0) - removed)
    if (quantity - removed > 0) left.push(removed ? { ...item, quantity: quantity - removed } : item)
  }
  return left
}

/** `items` plus any of `extra` it doesn't have yet. Repeating it changes nothing. */
export function includingLines<T extends LineLike>(items: T[], extra: T[]): T[] {
  const result = [...items]
  for (const item of extra) {
    const index = result.findIndex((existing) => lineKey(existing) === lineKey(item))
    if (index === -1) result.push(item)
    else if ((result[index].quantity ?? 0) < (item.quantity ?? 0)) result[index] = { ...result[index], quantity: item.quantity }
  }
  return result
}

/**
 * The server's items with whatever the shopper changed (from `before` to
 * `now`) while waiting for that answer.
 */
export function withLocalChanges<T extends LineLike>(serverItems: T[], before: T[], now: T[]): T[] {
  if (before === now) return serverItems
  const had = quantities(before)
  const has = quantities(now)
  const result = serverItems.map((item) => {
    const change = (has.get(lineKey(item)) ?? 0) - (had.get(lineKey(item)) ?? 0)
    return change ? { ...item, quantity: (item.quantity ?? 0) + change } : item
  })
  for (const item of now) {
    const added = (item.quantity ?? 0) - (had.get(lineKey(item)) ?? 0)
    if (added > 0 && !serverItems.some((s) => lineKey(s) === lineKey(item))) result.push({ ...item, quantity: added })
  }
  return result.filter((item) => (item.quantity ?? 0) > 0)
}
