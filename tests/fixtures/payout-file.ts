// Fake COD payout files in the layout of Shiprocket's, built in memory.
import * as XLSX from "xlsx"

export const HEADINGS = [
  "CRF ID", "AWB", "Delivered Date", "Shipped Date", "Order Id", "Courier", "Order Value",
  "Channel Name", "Remittance Date", "UTR", "total_adjusted_amt", "Linked CRF Ids",
]

export type Cells = Record<string, unknown>

export function payoutRow(cells: Cells = {}): Cells {
  return {
    "CRF ID": "9000001", AWB: "14112400000101", "Delivered Date": "2026-12-01", "Shipped Date": "2026-11-28", "Order Id": "a".repeat(24),
    Courier: "Fake Courier", "Order Value": 100, "Channel Name": "Fake", "Remittance Date": "2026-12-10", UTR: "FAKEUTR0001",
    total_adjusted_amt: 0, "Linked CRF Ids": "", ...cells,
  }
}

export type FileType = "xls" | "xlsx" | "csv"

export function payoutFile(
  rows: Cells[],
  { type = "xls", headings = HEADINGS, sheet = "AWB level report" }: { type?: FileType; headings?: string[]; sheet?: string } = {}
): Buffer {
  const awb = XLSX.utils.aoa_to_sheet([headings, ...rows.map((row) => headings.map((heading) => row[heading] ?? null))])
  // A cell given as { t, v, f } is used as it is
  for (const key of Object.keys(awb)) if (!key.startsWith("!") && awb[key].v?.t) awb[key] = awb[key].v
  if (type === "csv") return Buffer.from(XLSX.utils.sheet_to_csv(awb))
  const book = XLSX.utils.book_new()
  // The real columns of this sheet are not known, and the upload must not need them
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Not read"], ["x"]]), "CRF level report")
  XLSX.utils.book_append_sheet(book, awb, sheet)
  return XLSX.write(book, { type: "buffer", bookType: type === "xls" ? "biff8" : "xlsx", compression: true })
}
