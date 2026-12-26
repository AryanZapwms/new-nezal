// Reading Shiprocket's COD payout file: every format, dates and numbers as
// Excel changes them, wrong and damaged files, and the size limits. No database.
import { deflateRawSync } from "zlib"
import { describe, it, expect } from "vitest"
import * as XLSX from "xlsx"
import { PayoutFileError, readPayoutFile, sameAwb } from "@/lib/cod-payout-file"
import { MAX_PAYOUT_FILE_BYTES, MAX_PAYOUT_ROWS } from "@/lib/cod-payout-groups"
import { HEADINGS, payoutFile, payoutRow, type FileType } from "./fixtures/payout-file"

const TYPES: FileType[] = ["xls", "xlsx", "csv"]
const read = (file: Buffer) => readPayoutFile(file).rows
const errorOf = (file: Buffer) => {
  try {
    readPayoutFile(file)
  } catch (error) {
    if (error instanceof PayoutFileError) return error.message
    throw error
  }
  return null
}
const excelDate = (day: string) => Date.parse(day) / 86_400_000 + 25569

describe("the formats", () => {
  it.each(TYPES)("reads a %s file", (type) => {
    const rows = read(payoutFile([payoutRow({ "Order Id": "AB".repeat(12), "Order Value": 1234.5, total_adjusted_amt: -20 }), payoutRow({ "Linked CRF Ids": "9000002" })], { type }))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual({
      row: 2, orderId: "ab".repeat(12), crfId: "9000001", crfIdDamaged: false, awb: "14112400000101", utr: "FAKEUTR0001", utrDamaged: false,
      amount: 1234.5, day: "2026-12-10", adjustment: -20, linkedCrfIds: "",
    })
    expect(rows[1]).toMatchObject({ row: 3, adjustment: 0, linkedCrfIds: "9000002" })
  })

  it("starts with the old Excel signature, so .xls really is tested", () => {
    expect(payoutFile([payoutRow()]).subarray(0, 4).toString("hex")).toBe("d0cf11e0")
  })

  it("finds headings under a title, in another order and with other spelling, and skips empty rows", () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Remittance report"], [],
      ["utr", "ORDER ID", "crf_id", "Order value", "Remittance date", "awb", "Total Adjusted Amt", "New column"],
      ["U1", "c".repeat(24), "77", "₹1,050.00", "10 Dec 2026", "A1", "0.00", "x"], [],
      ["U1", "d".repeat(24), "77", "Rs. 20", "Dec 9, 2026", "A2", "-", "x"],
    ])
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, "awb level Report ")
    const rows = read(XLSX.write(book, { type: "buffer", bookType: "xlsx" }))
    expect(rows.map((r) => [r.row, r.amount, r.day, r.adjustment])).toEqual([[4, 1050, "2026-12-10", 0], [6, 20, "2026-12-09", 0]])
  })
})

describe("dates", () => {
  const dayOf = (value: unknown, type: FileType = "xls") => read(payoutFile([payoutRow({ "Remittance Date": value })], { type }))[0].day

  it.each([
    ["2026-12-03", "2026-12-03"],
    ["2026-12-03 18:45:10", "2026-12-03"],
    ["2026-12-03T18:45:10.000Z", "2026-12-03"],
    ["03-12-2026", "2026-12-03"],
    ["3/12/2026 09:00", "2026-12-03"],
    ["03 Dec 2026", "2026-12-03"],
    ["03-December-2026", "2026-12-03"],
    ["Dec 3, 2026", "2026-12-03"],
    ["31-02-2026", null],
    ["03 Foo 2026", null],
    ["soon", null],
    ["", null],
  ])("%s", (value, day) => {
    for (const type of TYPES) expect(dayOf(value, type), type).toBe(day)
  })

  it("reads real Excel dates, with or without a time, in both Excel calendars", () => {
    expect(dayOf(excelDate("2026-12-03"))).toBe("2026-12-03")
    expect(dayOf(excelDate("2026-12-03") + 0.9999)).toBe("2026-12-03")
    expect(dayOf(5)).toBeNull()
    const book = XLSX.read(payoutFile([payoutRow({ "Remittance Date": excelDate("2026-12-03") - 1462 })]))
    book.Workbook = { WBProps: { date1904: true } }
    expect(read(XLSX.write(book, { type: "buffer", bookType: "xlsx" }))[0].day).toBe("2026-12-03")
  })

  it("refuses the whole file if any date has the month first", () => {
    const rows = [payoutRow({ "Remittance Date": "03/12/2026" }), payoutRow({ "Delivered Date": "11/28/2026" })]
    for (const type of TYPES) expect(errorOf(payoutFile(rows, { type })), type).toContain("month first")
  })
})

describe("values that aren't what they seem", () => {
  it.each(TYPES)("notices ids that Excel shortened (%s)", (type) => {
    const [row] = read(payoutFile([payoutRow({ UTR: "1.41E+17", "CRF ID": "1.2E+15", AWB: "1.41124E+13" })], { type }))
    expect(row).toMatchObject({ utrDamaged: true, crfIdDamaged: true, awb: "1.41124E+13" })
  })

  it("notices numbers too long for Excel, and keeps the ones that fit", () => {
    const [long, short] = read(payoutFile([payoutRow({ UTR: 1234567890123456 }), payoutRow({ UTR: 123456789012345, AWB: 14112412345678 })]))
    expect(long.utrDamaged).toBe(true)
    expect(short).toMatchObject({ utr: "123456789012345", utrDamaged: false, awb: "14112412345678" })
  })

  it.each(["xls", "xlsx"] as const)("never takes the value of a formula (%s)", (type) => {
    // bf: "1-1" as .xls stores it, which the library doesn't write from f
    const formula = (v: unknown, f: string) => ({ t: typeof v === "number" ? "n" : "s", v, f, bf: [7, 0, 0x1e, 1, 0, 0x1e, 1, 0, 4] })
    const [row] = read(payoutFile([payoutRow({ "Order Value": formula(100, "50+50"), UTR: formula("U1", '"U"&1'), total_adjusted_amt: formula(0, "1-1") })], { type }))
    expect(row).toMatchObject({ amount: null, utrDamaged: true, adjustment: null })
  })

  it("treats errors and formulas written as text as damaged", () => {
    const rows = read(payoutFile([payoutRow({ UTR: "=1+1", total_adjusted_amt: "#REF!" }), payoutRow({ UTR: "#N/A", "Order Value": "=1+1" })], { type: "csv" }))
    expect(rows[0]).toMatchObject({ utrDamaged: true, adjustment: null })
    expect(rows[1]).toMatchObject({ utrDamaged: true, amount: null })
    const [row] = read(payoutFile([payoutRow({ total_adjusted_amt: { t: "e", v: 0x17 } })]))
    expect(row.adjustment).toBeNull()
  })
})

describe("the AWB check", () => {
  it.each([
    ["14112412345678", "14112412345678", true],
    ["sf123", "SF123", true],
    ["1.41124E+13", "14112412345678", true],
    ["1.4112E+13", "14112012345678", true],
    ["14112400000000", "14112412345678", true],
    ["1.41124E+13", "14112612345678", false],
    ["1.41124E+13", "1411241234567", false],
    ["14112412345679", "14112412345678", false],
    ["1.41124E+13", "SF1234567890", false],
    ["14112400000", "14112412345", false],
    ["100000", "123456", false],
  ])("%s and %s", (inFile, onOrder, same) => {
    expect(sameAwb(inFile, onOrder)).toBe(same)
  })
})

describe("wrong files", () => {
  const book = (name: string) => {
    const b = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(b, XLSX.utils.aoa_to_sheet([["Product", "Price"], ["Soap", 10]]), name)
    return XLSX.write(b, { type: "buffer", bookType: "biff8" }) as Buffer
  }

  it("says what is wrong", () => {
    expect(errorOf(book("Products"))).toContain('no "AWB level report" sheet')
    expect(errorOf(book("AWB level report"))).toContain("none of the columns")
    expect(errorOf(Buffer.from("Product,Price\nSoap,10\n"))).toContain("none of the columns")
    expect(errorOf(payoutFile([]))).toContain("has no orders")
    for (const text of ["", "   ", "<html><table><tr><td>UTR</td></tr></table></html>", '<?xml version="1.0"?><Workbook/>', "%PDF-1.7", "\u0000\u0001\u0002"]) {
      expect(errorOf(Buffer.from(text)), text).toContain("can't be read")
    }
    expect(errorOf(Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(2000)]))).toContain("can't be read")
    expect(errorOf(Buffer.concat([Buffer.from("504b0304", "hex"), Buffer.alloc(2000)]))).toBeTruthy()
    const cut = payoutFile([payoutRow()], { type: "xlsx" })
    expect(errorOf(cut.subarray(0, cut.length / 2))).toBeTruthy()
  })

  it.each(TYPES)("names the columns that are missing (%s)", (type) => {
    const headings = HEADINGS.filter((h) => !["UTR", "total_adjusted_amt", "Courier"].includes(h))
    expect(errorOf(payoutFile([payoutRow()], { type, headings }))).toBe("Columns missing from the file: UTR, total_adjusted_amt.")
  })
})

describe("limits", () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => payoutRow({ "Order Id": i.toString(16).padStart(24, "0") }))

  it.each(TYPES)("reads up to the row limit and refuses more (%s)", (type) => {
    const file = payoutFile(many(MAX_PAYOUT_ROWS), { type })
    expect(file.length).toBeLessThan(MAX_PAYOUT_FILE_BYTES)
    expect(read(file)).toHaveLength(MAX_PAYOUT_ROWS)
    expect(errorOf(payoutFile(many(MAX_PAYOUT_ROWS + 1), { type }))).toContain("more than 5,000 rows")
  })

  it.each(TYPES)("never leaves out rows that come after a long gap (%s)", (type) => {
    const rows = [payoutRow(), ...Array.from({ length: MAX_PAYOUT_ROWS + 50 }, () => ({})), payoutRow()]
    expect(errorOf(payoutFile(rows, { type }))).toContain("more than 5,000 rows")
  })

  it("refuses a small file that unpacks to a huge one, whatever size it claims", () => {
    const zip = (claimed: number) => {
      const name = Buffer.from("xl/workbook.xml")
      const data = deflateRawSync(Buffer.alloc(64 * 1024 * 1024))
      const local = Buffer.alloc(30)
      local.write("504b0304", 0, "hex")
      local.writeUInt16LE(8, 8)
      local.writeUInt32LE(data.length, 18)
      local.writeUInt32LE(claimed, 22)
      local.writeUInt16LE(name.length, 26)
      const central = Buffer.alloc(46)
      central.write("504b0102", 0, "hex")
      central.writeUInt16LE(8, 10)
      central.writeUInt32LE(data.length, 20)
      central.writeUInt32LE(claimed, 24)
      central.writeUInt16LE(name.length, 28)
      const end = Buffer.alloc(22)
      end.write("504b0506", 0, "hex")
      end.writeUInt16LE(1, 8)
      end.writeUInt16LE(1, 10)
      end.writeUInt32LE(central.length + name.length, 12)
      end.writeUInt32LE(local.length + name.length + data.length, 16)
      return Buffer.concat([local, name, data, central, name, end])
    }
    for (const claimed of [64 * 1024 * 1024, 100, 0]) {
      expect(zip(claimed).length).toBeLessThan(200_000)
      expect(errorOf(zip(claimed))).toContain("too large to open")
    }
  })
})
