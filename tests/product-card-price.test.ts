// The price on a shop card (components/product-card.tsx) must be the one the
// product page shows and checkout charges (lib/pricing.ts).
import { describe, expect, it, vi } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { resolveCurrentPrice } from "@/lib/pricing"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }))
vi.mock("next/image", () => ({ default: () => null }))
vi.mock("@/components/wishlist-button", () => ({ WishlistButton: () => null }))
vi.mock("@/components/ui/dialog", () => ({ Dialog: () => null, DialogContent: () => null, DialogHeader: () => null, DialogTitle: () => null }))
import ProductCard from "@/components/product-card"

const flash = { saleId: "s", saleName: "Flash", discountPercent: 20, endsAt: "2030-01-01T00:00:00.000Z" }
const size = (price: number, discountPrice?: number, extra: object = {}) =>
  ({ size: `${price}ml`, unit: "ml" as const, quantity: price, price, discountPrice, stock: 5, ...extra })

function card(sizes: any[], flashSale: typeof flash | null, product: { price: number; discountPrice?: number; salePercentage?: number }) {
  // As the shop passes them: applyFlashSale() has already put the sale on the base price
  const base = flashSale ? { discountPrice: resolveCurrentPrice({ _id: "p", ...product }, new Map([["p", flashSale]])).discountPrice } : {}
  const html = renderToStaticMarkup(
    createElement(ProductCard as any, {
      id: "p", name: "Fake", company: { name: "N", slug: "n" }, sizes, stock: 5, ...product, ...base,
      flashSale, salePercentage: flashSale?.discountPercent ?? product.salePercentage,
    }),
  )
  return Number(html.replace(/<!-- -->/g, "").match(/₹([\d,]+)/)![1].replace(",", ""))
}

describe("shop card price", () => {
  it.each([
    ["size with its own sale price", [size(369, 319)]],
    ["own sale price lower than the flash price", [size(400, 100)]],
    ["two sizes: the cheapest in the flash sale", [size(300, 290), size(500, 200)]],
    ["no own sale price", [size(255)]],
    ["a pack isn't what the card opens on", [size(300, 250), size(90, 80, { packOf: 3 })]],
  ])("%s: matches the product page, in a flash sale", (_name, sizes) => {
    const product = { price: 300 }
    const single = sizes.filter((s: any) => !s.packOf)
    const expected = Math.min(...single.map((s) => resolveCurrentPrice({ _id: "p", ...product }, new Map([["p", flash]]), s).discountPrice!))
    expect(card(sizes, flash, product)).toBe(expected)
  })

  it("without a flash sale nothing changes", () => {
    expect(card([size(369, 319)], null, { price: 369 })).toBe(319)
    expect(card([size(200)], null, { price: 200, salePercentage: 10 })).toBe(180)
    expect(card([size(200)], null, { price: 200 })).toBe(200)
  })
})
