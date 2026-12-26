// lib/checkout-items.ts
//
// Which cart lines our own checkout accepts, and what each one costs now.
import mongoose from "mongoose"
import { Product } from "@/lib/models/product"
import { roundMoney } from "@/lib/checkout-math"
import type { FlashSaleInfo } from "@/lib/flashSale"
import { isHiddenSize } from "@/lib/product-packs"
import { resolveCurrentPrice } from "@/lib/pricing"
import { sizeLabel } from "@/lib/size-label"

/** The most of one size or pack in an order. Larger orders go through our team. */
export const MAX_ITEM_QUANTITY = 50
/** The most different lines in an order. */
export const MAX_ORDER_LINES = 50

export function isItemQuantity(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_ITEM_QUANTITY
}

/** Something about the order the customer has to change. The message is shown to them. */
export class CheckoutItemError extends Error {}

export interface CheckoutLine {
  product: mongoose.Types.ObjectId
  name: string
  quantity: number
  /** What one costs now, sale included */
  price: number
  gstPercent: number
  taxableValue: number
  gstAmount: number
  selectedSize?: {
    size: string
    unit?: string
    quantity?: number
    price: number
    discountPrice?: number
  }
}

/**
 * Checks every line and prices it from the database. Only the product, size,
 * SKU and quantity are read from the request. Needs a connected database.
 * Throws CheckoutItemError.
 */
export async function priceCheckoutLines(items: unknown, flashSaleMap: Map<string, FlashSaleInfo>) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new CheckoutItemError("There are no items to order.")
  }
  if (items.length > MAX_ORDER_LINES) {
    throw new CheckoutItemError(`An order can have at most ${MAX_ORDER_LINES} different items.`)
  }

  const ids = items.map((item) => String(item?.product ?? ""))
  const found = await Product.find({ _id: { $in: ids.filter((id) => mongoose.isObjectIdOrHexString(id)) } }).lean()
  const products = new Map<string, any>((found as any[]).map((p) => [String(p._id), p]))

  const lines: CheckoutLine[] = []
  const ordered = new Map<string, number>()

  items.forEach((item, i) => {
    const product = products.get(ids[i])
    if (!product || product.isActive === false) {
      throw new CheckoutItemError(
        product
          ? `${product.name} is no longer available. Please remove it from your cart.`
          : "An item in your cart is no longer available. Please remove it and try again."
      )
    }

    const wanted = item.selectedSize
    const sizeName = wanted?.size
    const size = sizeName
      ? product.sizes?.find((s: any) => s.size === sizeName && (wanted.sku ? s.sku === wanted.sku : true))
      : null
    if (sizeName && (!size || isHiddenSize(size))) {
      throw new CheckoutItemError(`Selected size "${String(sizeName).slice(0, 60)}" is no longer available for ${product.name}`)
    }

    // The same size on two lines counts together
    const key = `${ids[i]}|${size ? size.size : ""}`
    const total = (ordered.get(key) ?? 0) + (isItemQuantity(item.quantity) ? item.quantity : 0)
    ordered.set(key, total)
    const label = `${product.name}${size ? ` (${sizeLabel(size)})` : ""}`
    if (!isItemQuantity(item.quantity) || total > MAX_ITEM_QUANTITY) {
      throw new CheckoutItemError(`Please choose a quantity from 1 to ${MAX_ITEM_QUANTITY} for ${label}.`)
    }
    if ((size ? size.stock : product.stock) < total) {
      throw new CheckoutItemError(`Insufficient stock for ${product.name}`)
    }

    // The sale that applies now, the way every page shows it (lib/pricing.ts)
    const resolved = resolveCurrentPrice(product, flashSaleMap, size ?? null)
    const price = resolved.discountPrice ?? resolved.price
    const gstPercent = product.gstPercent ?? 0
    const lineTotal = price * item.quantity
    const taxable = gstPercent > 0 ? lineTotal / (1 + gstPercent / 100) : lineTotal

    lines.push({
      product: product._id,
      name: product.name,
      quantity: item.quantity,
      price,
      gstPercent,
      taxableValue: roundMoney(taxable),
      gstAmount: roundMoney(lineTotal - taxable),
      selectedSize: size
        ? {
            size: size.size,
            unit: size.unit,
            quantity: size.quantity,
            price: resolved.price,
            discountPrice: resolved.discountPrice,
          }
        : undefined,
    })
  })

  return { lines, products }
}
