// lib/product-stock.ts
//
// A product's real stock for the admin product list. Products with sizes keep
// stock on each size and pack, and their own `stock` field isn't what
// customers buy from; products without sizes use that field.

import { isHiddenSize } from "@/lib/product-packs"
import { sizeLabel } from "@/lib/size-label"

export interface StockSize {
  size: string
  unit?: string
  stock?: number | null
  hidden?: boolean | null
}

export interface StockRow {
  label: string
  stock: number
  hidden: boolean
  outOfStock: boolean
}

export interface StockSummary {
  /** What can be sold: every visible size and pack, or the product's own stock */
  total: number
  outOfStock: boolean
  /** One per size and pack, hidden ones too; empty for products without sizes */
  rows: StockRow[]
}

const units = (stock: number | null | undefined) => (typeof stock === "number" && Number.isFinite(stock) ? stock : 0)

export function stockSummary(product: { stock?: number | null; sizes?: StockSize[] | null }): StockSummary {
  const rows = (product.sizes ?? []).map((s) => {
    const stock = units(s.stock)
    return { label: sizeLabel(s) || "Unnamed size", stock, hidden: isHiddenSize(s), outOfStock: stock <= 0 }
  })
  const total = rows.length
    ? rows.reduce((sum, r) => (r.hidden ? sum : sum + Math.max(0, r.stock)), 0)
    : units(product.stock)
  return { total, outOfStock: total <= 0, rows }
}
