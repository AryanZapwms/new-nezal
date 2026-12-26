// Size text and the order success summary rows (display only).
import { describe, expect, it } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { sizeLabel } from "@/lib/size-label"
import { OrderSummaryTotals, formatRupees } from "@/components/order-summary-totals"

describe("sizeLabel", () => {
  it("never repeats the unit", () => {
    expect(sizeLabel({ size: "Pack of 3 (30ml)", unit: "ml" })).toBe("Pack of 3 (30ml)")
    expect(sizeLabel({ size: "50gm", unit: "g" })).toBe("50gm")
    expect(sizeLabel({ size: "100g", unit: "g" })).toBe("100g")
    expect(sizeLabel({ size: "3-pack (300g)", unit: "g" })).toBe("3-pack (300g)")
  })

  it("adds the unit to a bare number", () => {
    expect(sizeLabel({ size: "250", unit: "ml" })).toBe("250ml")
    expect(sizeLabel({ size: "1.5", unit: "l" })).toBe("1.5l")
  })

  it("is empty without a size", () => {
    expect(sizeLabel(undefined)).toBe("")
    expect(sizeLabel({ size: "", unit: "ml" })).toBe("")
    expect(sizeLabel({ size: "250" })).toBe("250")
  })
})

function rows(props: Parameters<typeof OrderSummaryTotals>[0]) {
  const html = renderToStaticMarkup(createElement(OrderSummaryTotals, props))
  const found: Record<string, string> = {}
  for (const m of html.matchAll(/data-summary-row="([a-z]+)"><dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)) {
    found[m[1]] = `${m[2]} | ${m[3]}`
  }
  return found
}

describe("OrderSummaryTotals", () => {
  it("adds up: items, discount and COD charge to the saved total", () => {
    expect(
      rows({
        items: [{ price: 1006, quantity: 2 }],
        discountAmount: 125,
        couponCode: "SAVE125",
        shippingAmount: 0,
        codCharge: 50,
        totalAmount: 1937,
        totalLabel: "To pay on delivery",
      })
    ).toEqual({
      items: "Items | ₹2,012",
      discount: "Discount (SAVE125) | -₹125",
      delivery: "Delivery | Free",
      cod: "COD charge | ₹50",
      total: "To pay on delivery | ₹1,937",
    })
  })

  it("shows delivery and leaves out rows that are zero", () => {
    expect(
      rows({ items: [{ price: 499, quantity: 1 }], shippingAmount: 60, totalAmount: 559, totalLabel: "Total paid" })
    ).toEqual({ items: "Items | ₹499", delivery: "Delivery | ₹60", total: "Total paid | ₹559" })
  })

  it("never changes the saved total: a gap is shown as its own row", () => {
    expect(
      rows({ items: [{ price: 500, quantity: 2 }], discountAmount: 0, totalAmount: 950, totalLabel: "Total paid" })
    ).toEqual({
      items: "Items | ₹1,000",
      delivery: "Delivery | Free",
      adjustment: "Other adjustments | -₹50",
      total: "Total paid | ₹950",
    })
  })

  it("formats paise only when there are some", () => {
    expect(formatRupees(1937)).toBe("₹1,937")
    expect(formatRupees(1936.5)).toBe("₹1,936.50")
  })
})
