// lib/cod-payout-file.ts
//
// Reads Shiprocket's COD payout file (.xls, .xlsx or .csv) into plain rows.
// Nothing here touches the database, and the file is never written anywhere.
// Formulas are never run: a cell that has one counts as unreadable.
import { createHash } from "crypto"
import { inflateRawSync } from "zlib"
import * as XLSX from "xlsx"
import { parseDay } from "@/lib/india-time"
import { MAX_PAYOUT_ROWS } from "@/lib/cod-payout-groups"

const SHEET = "AWB level report"
const REQUIRED = {
  crfId: "CRF ID",
  awb: "AWB",
  orderId: "Order Id",
  amount: "Order Value",
  remittanceDate: "Remittance Date",
  utr: "UTR",
  adjustment: "total_adjusted_amt",
} as const
// Used if they are there
const OPTIONAL = { deliveredDate: "Delivered Date", shippedDate: "Shipped Date", linkedCrfIds: "Linked CRF Ids" } as const
const COLUMNS = { ...REQUIRED, ...OPTIONAL }
type Column = keyof typeof COLUMNS

/** The headings may have a title above them */
const HEADER_ROWS = 10
const READ_ROWS = HEADER_ROWS + MAX_PAYOUT_ROWS + 1
/** An .xlsx is a zip file: how large it may be once unpacked */
const MAX_UNZIPPED_BYTES = 30 * 1024 * 1024
const MAX_ZIP_ENTRIES = 500
const MAX_TEXT = 200

/** Something wrong with the file. The message is shown to the admin. */
export class PayoutFileError extends Error {}

export interface FileRow {
  row: number
  orderId: string
  crfId: string
  /** The CRF ID is there but damaged: shortened by Excel, an error or a formula */
  crfIdDamaged: boolean
  awb: string
  utr: string
  utrDamaged: boolean
  /** In rupees; null if it can't be read */
  amount: number | null
  day: string | null
  /** 0 if there is none, null if it can't be read */
  adjustment: number | null
  linkedCrfIds: string
}

export function readPayoutFile(file: Buffer): { fileHash: string; rows: FileRow[] } {
  const { sheet, date1904 } = openSheet(file)
  const data = (sheet["!data"] ?? []) as (XLSX.CellObject | undefined)[][]
  // Set by the library when the sheet goes on after the last row it was told to read
  if (sheet["!fullref"] && XLSX.utils.decode_range(sheet["!fullref"]).e.r >= READ_ROWS) throw tooMany()

  const { headerRow, columns } = findColumns(data)
  const rows: FileRow[] = []
  let monthFirst = false
  for (let r = headerRow + 1; r < data.length; r++) {
    const cell = (column: Column) => readCell(columns[column] === undefined ? undefined : data[r]?.[columns[column]!])
    if ((Object.keys(COLUMNS) as Column[]).every((column) => !cell(column).text)) continue
    const [remitted, delivered, shipped] = [cell("remittanceDate"), cell("deliveredDate"), cell("shippedDate")].map((c) => readDate(c, date1904))
    monthFirst ||= [remitted, delivered, shipped].some((date) => date.monthFirst)
    rows.push({
      row: r + 1,
      orderId: cell("orderId").text.toLowerCase(),
      crfId: cell("crfId").text,
      crfIdDamaged: cell("crfId").damaged,
      awb: cell("awb").text,
      utr: cell("utr").text,
      utrDamaged: cell("utr").damaged,
      amount: readAmount(cell("amount")),
      day: remitted.day,
      adjustment: /^(|-+|na|n\/a|nil|none|null)$/i.test(cell("adjustment").text) ? 0 : readAmount(cell("adjustment")),
      linkedCrfIds: cell("linkedCrfIds").text,
    })
  }
  if (!rows.length) throw new PayoutFileError(`The "${SHEET}" has no orders in it.`)
  if (rows.length > MAX_PAYOUT_ROWS) throw tooMany()
  // 03/12/2026 would be saved as the wrong day, so none of the dates can be trusted
  if (monthFirst) {
    throw new PayoutFileError("The dates in this file have the month first (such as 12/25/2026). Upload the file as Shiprocket sent it, without saving it again in Excel.")
  }
  return { fileHash: createHash("sha256").update(file).digest("hex"), rows }
}

const tooMany = () =>
  new PayoutFileError(`This file has more than ${MAX_PAYOUT_ROWS.toLocaleString("en-IN")} rows. Split it into smaller files.`)
const UNREADABLE = "This file can't be read. Upload Shiprocket's payout file (.xls, .xlsx or .csv)."

function openSheet(file: Buffer): { sheet: XLSX.WorkSheet; date1904: boolean } {
  const isXls = file.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"))
  const isXlsx = file.subarray(0, 4).equals(Buffer.from("504b0304", "hex"))
  const options: XLSX.ParsingOptions = { dense: true, cellFormula: true, cellHTML: false, cellText: false, sheetRows: READ_ROWS }

  if (!isXls && !isXlsx) {
    const text = file[0] === 0xff && file[1] === 0xfe ? file.toString("utf16le") : file.toString("utf8")
    // A web page, a PDF or an image is not a CSV
    if (/^\uFEFF?\s*(<|%PDF)/.test(text) || text.includes("\0") || !text.trim()) throw new PayoutFileError(UNREADABLE)
    // Counted here: the library stops at sheetRows without saying so
    if ((text.match(/\r\n|\r|\n/g)?.length ?? 0) > READ_ROWS) throw tooMany()
    // raw: no guessing, so 03/12/2026 stays as it is written
    const book = XLSX.read(text.replace(/^\uFEFF/, ""), { ...options, type: "string", raw: true })
    return { sheet: book.Sheets[book.SheetNames[0]], date1904: false }
  }

  if (isXlsx) checkUnzippedSize(file)
  let book: XLSX.WorkBook
  try {
    book = XLSX.read(file, { ...options, type: "buffer" })
  } catch (error) {
    if (/password/i.test(String((error as Error)?.message))) {
      throw new PayoutFileError("This file has a password. Remove it and upload the file again.")
    }
    throw new PayoutFileError(UNREADABLE)
  }
  const name = book.SheetNames.find((sheetName) => simplify(sheetName) === simplify(SHEET))
  if (!name) throw new PayoutFileError(`This file has no "${SHEET}" sheet. Upload Shiprocket's COD payout file.`)
  return { sheet: book.Sheets[name], date1904: !!book.Workbook?.WBProps?.date1904 }
}

/** Refuses a zip that unpacks to far more than its size. The sizes written in a zip can be false, so it is measured. */
function checkUnzippedSize(file: Buffer) {
  const end = file.lastIndexOf(Buffer.from("504b0506", "hex"))
  if (end < 0 || end + 22 > file.length) throw new PayoutFileError(UNREADABLE)
  const entries = file.readUInt16LE(end + 10)
  let left = MAX_UNZIPPED_BYTES
  try {
    if (entries > MAX_ZIP_ENTRIES) throw new RangeError("Too many entries")
    let at = file.readUInt32LE(end + 16)
    for (let i = 0; i < entries; i++) {
      const local = file.readUInt32LE(at + 42)
      const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28)
      left -=
        file.readUInt16LE(local + 8) === 8
          ? inflateRawSync(file.subarray(start), { maxOutputLength: Math.max(left, 1) }).length
          : file.readUInt32LE(at + 20)
      if (left <= 0) throw new RangeError("Too large")
      at += 46 + file.readUInt16LE(at + 28) + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32)
    }
  } catch {
    throw new PayoutFileError("This Excel file is damaged or too large to open.")
  }
}

const simplify = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "")

function findColumns(data: (XLSX.CellObject | undefined)[][]) {
  const wanted = Object.entries(COLUMNS) as [Column, string][]
  let best = { headerRow: 0, columns: {} as Partial<Record<Column, number>> }
  for (let r = 0; r < Math.min(HEADER_ROWS, data.length); r++) {
    const headings = Array.from(data[r] ?? [], (cell) => simplify(readCell(cell).text))
    const columns: Partial<Record<Column, number>> = {}
    for (const [column, heading] of wanted) {
      const at = headings.indexOf(simplify(heading))
      if (at >= 0) columns[column] = at
    }
    if (Object.keys(columns).length > Object.keys(best.columns).length) best = { headerRow: r, columns }
  }
  const missing = (Object.keys(REQUIRED) as (keyof typeof REQUIRED)[]).filter((column) => best.columns[column] === undefined)
  if (missing.length === Object.keys(REQUIRED).length) {
    throw new PayoutFileError(`This is not Shiprocket's COD payout file: it has none of the columns of the "${SHEET}".`)
  }
  if (missing.length) throw new PayoutFileError(`Columns missing from the file: ${missing.map((column) => REQUIRED[column]).join(", ")}.`)
  return best
}

interface Value {
  text: string
  number: number | null
  /** Not the real value: shortened by Excel, an error or a formula */
  damaged: boolean
}

/** A long number as Excel shows it, without its last digits */
const SHORTENED = /^\d(\.\d+)?e\+?\d+$/i
const ERROR_OR_FORMULA = /^(=|#(N\/A|REF!|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!|#+$))/i

function readCell(cell: XLSX.CellObject | undefined): Value {
  if (cell && (cell.f || cell.F || cell.t === "e")) return { text: "(formula or error)", number: null, damaged: true }
  if (!cell || cell.v == null) return { text: "", number: null, damaged: false }
  if (typeof cell.v === "number") {
    // Excel keeps 15 digits
    return { text: String(cell.v), number: cell.v, damaged: Math.abs(cell.v) >= 1e15 }
  }
  const text = String(cell.v).slice(0, MAX_TEXT).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().replace(/^'/, "")
  return { text, number: null, damaged: SHORTENED.test(text) || ERROR_OR_FORMULA.test(text) }
}

function readAmount({ text, number }: Value): number | null {
  const plain = text.replace(/^(₹|rs\.?)/i, "").replace(/[,\s]/g, "")
  const value = number ?? (/^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : NaN)
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const DAY_MS = 24 * 60 * 60 * 1000

/** An Excel date, or text with the year first or (as in India) the day first. A time after it is ignored. */
function readDate({ text, number }: Value, from1904: boolean): { day: string | null; monthFirst?: boolean } {
  if (number !== null) {
    // Days since 30 December 1899; anything outside 2000 to 2099 is not a date
    const days = Math.floor(number + 1e-6) + (from1904 ? 1462 : 0)
    return { day: days >= 36526 && days <= 73050 ? new Date(Date.UTC(1899, 11, 30) + days * DAY_MS).toISOString().slice(0, 10) : null }
  }
  const day = (y: string, m: string | number, d: string) => parseDay(`${y}-${String(m).padStart(2, "0")}-${d.padStart(2, "0")}`)
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(text)
  if (match) return { day: day(match[1], match[2], match[3]) }
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?!\d)/.exec(text)
  if (match) {
    const [, first, second, year] = match
    const found = day(year, second, first)
    return { day: found, monthFirst: !found && !!day(year, first, second) }
  }
  match = /^(\d{1,2})[-\s]+([a-z]{3})[a-z]*[-,\s]+(\d{4})(?!\d)/i.exec(text)
  if (match) return { day: day(match[3], MONTHS.indexOf(match[2].toLowerCase()) + 1, match[1]) }
  match = /^([a-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})(?!\d)/i.exec(text)
  if (match) return { day: day(match[3], MONTHS.indexOf(match[1].toLowerCase()) + 1, match[2]) }
  return { day: null }
}

/**
 * Whether the file's AWB is the order's. A shortened one (1.41124E+13, or
 * 14112400000000 once that was saved again) is compared by the digits left.
 * Excel only shortens numbers of 12 digits or more.
 */
export function sameAwb(inFile: string, onOrder: string): boolean {
  const [a, b] = [inFile, onOrder].map((awb) => awb.trim().toUpperCase())
  if (a === b) return true
  if (!/^\d+$/.test(b)) return false
  const digits = SHORTENED.test(a) ? a.replace(/E.*/, "").replace(".", "") : /^\d{7,}0{5}$/.test(a) ? a.replace(/0+$/, "") : null
  if (!digits) return false
  return Number(a).toExponential(digits.length - 1) === Number(b).toExponential(digits.length - 1)
}
