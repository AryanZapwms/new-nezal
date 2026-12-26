// Real stock in the admin product list (lib/product-stock.ts).
import { describe, it, expect } from "vitest"
import { stockSummary } from "@/lib/product-stock"

describe("stockSummary", () => {
  it("no sizes: the product's own stock", () => {
    expect(stockSummary({ stock: 7 })).toEqual({ total: 7, outOfStock: false, rows: [] })
    expect(stockSummary({ stock: 0, sizes: [] })).toMatchObject({ total: 0, outOfStock: true })
    expect(stockSummary({})).toMatchObject({ total: 0, outOfStock: true })
  })

  it("several sizes and packs: each one, and their total, never the product's own stock", () => {
    expect(stockSummary({ stock: 999, sizes: [
      { size: "100", unit: "ml", stock: 4 }, { size: "250ml", unit: "ml", stock: 0 }, { size: "Pack of 2 (100ml)", unit: "ml", stock: 3 },
    ] })).toEqual({
      total: 7, outOfStock: false,
      rows: [
        { label: "100ml", stock: 4, hidden: false, outOfStock: false },
        { label: "250ml", stock: 0, hidden: false, outOfStock: true },
        { label: "Pack of 2 (100ml)", stock: 3, hidden: false, outOfStock: false },
      ],
    })
  })

  it("hidden sizes are listed but not counted", () => {
    const s = stockSummary({ stock: 50, sizes: [{ size: "100ml", stock: 0 }, { size: "250ml", stock: 20, hidden: true }] })
    expect(s).toMatchObject({ total: 0, outOfStock: true })
    expect(s.rows[1]).toEqual({ label: "250ml", stock: 20, hidden: true, outOfStock: false })
  })

  it("a negative or missing size stock never lowers the total", () => {
    expect(stockSummary({ sizes: [{ size: "a", stock: -2 }, { size: "b" }, { size: "c", stock: 5 }] })).toMatchObject({ total: 5, outOfStock: false })
  })
})
