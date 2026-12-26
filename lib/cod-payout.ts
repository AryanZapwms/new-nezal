// lib/cod-payout.ts
//
// Marks COD orders as received from Shiprocket's payout file: sorts the rows
// into groups for the preview, saves the ones the admin confirmed, and undoes
// a whole upload. The orders themselves are changed only by lib/cod-tracking.ts.
//
// The browser sends the file again to confirm it, so nothing is kept between
// the two steps, and every row is checked against the orders as they are then.
import { Order } from "@/lib/models/order"
import { CodPayoutUpload } from "@/lib/models/cod-payout-upload"
import { codStateOf } from "@/lib/cod-status"
import { markCodReceivedFromPayout, RETURNED_SHIPPING, undoCodReceived, type PayoutReceipt } from "@/lib/cod-tracking"
import { sameAwb, type FileRow } from "@/lib/cod-payout-file"
import {
  PAYOUT_GROUPS,
  PAYOUT_GROUP_LABELS,
  type PayoutGroup,
  type PayoutPreview,
  type PayoutRow,
  type PayoutSaved,
  type PayoutSkipped,
  type PayoutSummary,
  type PayoutTotal,
  type PayoutUpload,
} from "@/lib/cod-payout-groups"
import { INDIA_TIME_ZONE, indiaDay } from "@/lib/india-time"

/** How far the file's amount may be from the order total, in paise */
const MAX_DIFFERENCE = 100
const ORDER_FIELDS =
  "orderNumber totalAmount createdAt awbCode orderStatus shippingStatus paymentMethod paymentStatus shiprocketPaymentType codCharge " +
  "codTracking.status codTracking.receivedOn codTracking.reference"

const RETURN_REASONS: Record<string, string> = {
  rto_initiated: "The parcel is on its way back",
  rto_delivered: "The parcel came back",
  cancelled: "The order was cancelled",
}

const dateText = (date: Date) =>
  new Date(date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: INDIA_TIME_ZONE })
const paise = (rupees: number) => Math.round(rupees * 100)
const add = (total: PayoutTotal | undefined, amount: number): PayoutTotal => ({
  count: (total?.count ?? 0) + 1,
  amount: (paise(total?.amount ?? 0) + paise(amount)) / 100,
})

interface CheckedRow {
  row: PayoutRow
  order: any | null
}

/** Finds each row's order and the group it belongs to */
async function checkRows(fileRows: FileRow[]): Promise<CheckedRow[]> {
  const rowsOf = new Map<string, number[]>()
  for (const { orderId, row } of fileRows) if (orderId) rowsOf.set(orderId, [...(rowsOf.get(orderId) ?? []), row])
  const ids = [...rowsOf.keys()].filter((id) => /^[0-9a-f]{24}$/.test(id))
  const orders: any[] = await Order.find({ _id: { $in: ids } }).select(ORDER_FIELDS).lean()
  const byId = new Map(orders.map((order) => [String(order._id), order]))
  const today = indiaDay(new Date())

  return fileRows.map((fileRow) => {
    const order = byId.get(fileRow.orderId) ?? null
    const others = (rowsOf.get(fileRow.orderId) ?? []).filter((row) => row !== fileRow.row)
    const [group, reason] = groupOf(fileRow, order, others, today)
    const { row, orderId, crfId, awb, utr, amount, day, linkedCrfIds } = fileRow
    return {
      order,
      row: {
        row, orderId, crfId, awb, utr, amount, day, linkedCrfIds,
        orderNumber: order?.orderNumber ?? null,
        orderTotal: order?.totalAmount ?? null,
        state: order ? codStateOf(order) : null,
        group,
        reason,
      },
    }
  })
}

function groupOf(row: FileRow, order: any | null, others: number[], today: string): [PayoutGroup, string | null] {
  if (!row.orderId) return ["not_found", "No Order Id in the file"]
  // Even if the rows are the same: which of them is right is not ours to guess
  if (others.length) return ["repeated", `Also in row ${others.slice(0, 5).join(", ")}${others.length > 5 ? " and more" : ""}`]
  if (!order) return ["not_found", "No order with this Order Id"]

  const state = codStateOf(order)
  if (!state) return ["not_cod", null]
  if (state === "received") {
    const { receivedOn, reference } = order.codTracking
    return ["received", [receivedOn && `Received on ${dateText(receivedOn)}`, reference && `reference ${reference}`].filter(Boolean).join(", ") || null]
  }
  // Cash that was collected stays owed to us if the customer returns the order later,
  // but not if the parcel itself came back (see markCodReturned)
  const cameBack =
    state === "collected"
      ? order.shippingStatus === "rto_delivered"
      : state === "returned" || order.orderStatus === "cancelled" || RETURNED_SHIPPING.includes(order.shippingStatus)
  if (cameBack) return ["returned", RETURN_REASONS[order.shippingStatus] ?? (order.orderStatus === "cancelled" ? RETURN_REASONS.cancelled : null)]

  if (row.adjustment === null) return ["adjustment", "The adjustment can't be read"]
  if (row.adjustment !== 0) return ["adjustment", `Adjusted by Rs ${row.adjustment.toFixed(2)}`]

  const problem = problemWith(row, order, today)
  if (problem) return ["check", problem]
  const difference = paise(row.amount!) - paise(order.totalAmount)
  if (Math.abs(difference) > MAX_DIFFERENCE) {
    return ["amount_differs", `Rs ${(Math.abs(difference) / 100).toFixed(2)} ${difference < 0 ? "less" : "more"} than the order total`]
  }
  return ["ready", null]
}

/** What would be saved must be complete and make sense */
function problemWith(row: FileRow, order: any, today: string): string | null {
  if (row.amount === null || row.amount <= 0) return "The Order Value can't be read"
  if (!row.crfId) return "No CRF ID"
  if (row.crfIdDamaged) return "The CRF ID is not complete in the file"
  if (!row.utr) return "No UTR, so it may not be paid yet"
  if (row.utrDamaged) return "The UTR is not complete in the file"
  if (!row.day) return "The Remittance Date is missing or can't be read"
  if (row.day > today) return "The Remittance Date is in the future"
  if (row.day < indiaDay(new Date(order.createdAt))) return "The Remittance Date is before the order was placed"
  if (row.awb && order.awbCode && !sameAwb(row.awb, order.awbCode)) return `The order has another AWB: ${order.awbCode}`
  return null
}

export async function previewPayout(file: { fileHash: string; rows: FileRow[] }): Promise<PayoutPreview> {
  const rows = (await checkRows(file.rows)).map((checked) => checked.row)
  const groups = Object.fromEntries(PAYOUT_GROUPS.map((group) => [group, { count: 0, amount: 0 }])) as PayoutPreview["groups"]
  const payouts = new Map<string, PayoutSummary>()
  let total: PayoutTotal = { count: 0, amount: 0 }
  for (const { crfId, day, utr, amount, group } of rows) {
    const value = amount ?? 0
    total = add(total, value)
    groups[group] = add(groups[group], value)
    const payout = payouts.get(crfId) ?? { crfId, days: [], utrs: [], groups: {}, count: 0, amount: 0 }
    if (day && !payout.days.includes(day)) payout.days.push(day)
    if (utr && !payout.utrs.includes(utr)) payout.utrs.push(utr)
    payout.groups[group] = add(payout.groups[group], value)
    payouts.set(crfId, Object.assign(payout, add(payout, value)))
  }
  return { fileHash: file.fileHash, rows, total, groups, payouts: [...payouts.values()] }
}

/** Order id to the admin's note (null if there is none) */
export type PayoutChoices = Map<string, string | null>

export async function savePayout(input: {
  file: { fileHash: string; rows: FileRow[] }
  choices: PayoutChoices
  admin: string
}): Promise<PayoutSaved> {
  const { file, choices, admin } = input
  const byId = new Map((await checkRows(file.rows)).map((checked) => [checked.row.orderId, checked]))
  const skipped: PayoutSkipped[] = []
  const receipts: PayoutReceipt[] = []
  for (const [id, note] of choices) {
    const found = byId.get(id)
    if (!found) {
      skipped.push({ id, orderNumber: null, reason: "Not in this file" })
      continue
    }
    const { row, order } = found
    if (row.group === "ready" || (row.group === "amount_differs" && note)) {
      receipts.push({ order, day: row.day!, utr: row.utr, crfId: row.crfId, amount: row.amount!, note })
    } else {
      const reason = row.group === "amount_differs" ? "Amount differs: a note is needed" : [PAYOUT_GROUP_LABELS[row.group], row.reason].filter(Boolean).join(": ")
      skipped.push({ id, orderNumber: row.orderNumber, reason })
    }
  }
  if (!receipts.length) return { uploadId: null, saved: { count: 0, amount: 0 }, skipped }

  const recordOf = (list: PayoutReceipt[]) => ({
    crfIds: [...new Set(list.map((receipt) => receipt.crfId))],
    ...list.reduce((total, receipt) => add(total, receipt.amount), { count: 0, amount: 0 } as PayoutTotal),
    orders: list.map(({ order, amount }) => ({
      order: order._id,
      amount,
      totalAmount: order.totalAmount,
      orderStatus: order.orderStatus,
      shippingStatus: order.shippingStatus,
      paymentStatus: order.paymentStatus,
    })),
  })
  // Saved first, so the upload can be undone even if the server stops halfway
  const upload = await CodPayoutUpload.create({ by: admin, fileHash: file.fileHash, ...recordOf(receipts) })
  const uploadId = String(upload._id)
  const marked = await markCodReceivedFromPayout(receipts, { admin, batch: uploadId })

  const saved = receipts.filter((receipt) => marked.has(String(receipt.order._id)))
  for (const { order } of receipts) {
    const id = String(order._id)
    if (!marked.has(id)) skipped.push({ id, orderNumber: order.orderNumber, reason: "Changed by someone else while saving" })
  }
  if (!saved.length) {
    await CodPayoutUpload.deleteOne({ _id: upload._id })
    return { uploadId: null, saved: { count: 0, amount: 0 }, skipped }
  }
  const record = recordOf(saved)
  if (saved.length < receipts.length) await CodPayoutUpload.updateOne({ _id: upload._id }, { $set: record })
  return { uploadId, saved: { count: record.count, amount: record.amount }, skipped }
}

/** Takes back everything an upload marked, except orders that changed since. Null if there is no such upload. */
export async function undoPayoutUpload(uploadId: string, admin: string): Promise<{ undone: number; skipped: PayoutSkipped[] } | null> {
  const upload = await CodPayoutUpload.findById(uploadId).lean()
  if (!upload) return null
  const ids: string[] = upload.orders.map((entry: any) => String(entry.order))
  const orders: any[] = await Order.find({ _id: { $in: ids } }).select(`${ORDER_FIELDS} codTracking.batch`).lean()
  const byId = new Map(orders.map((order) => [String(order._id), order]))

  const skipped: PayoutSkipped[] = []
  const unchanged: string[] = []
  for (const entry of upload.orders) {
    const id = String(entry.order)
    const order = byId.get(id)
    const reason = !order ? "The order was deleted" : changeSince(entry, order, uploadId)
    if (reason) skipped.push({ id, orderNumber: order?.orderNumber ?? null, reason })
    else unchanged.push(id)
  }
  if (!unchanged.length) return { undone: 0, skipped }

  const result = await undoCodReceived({ orderIds: unchanged, admin, batch: uploadId })
  if (result.updated.length) {
    await CodPayoutUpload.updateOne(
      { _id: upload._id },
      { $set: { undoneAt: new Date(), undoneBy: admin }, $inc: { undoneCount: result.updated.length } }
    )
  }
  return { undone: result.updated.length, skipped: [...skipped, ...result.skipped] }
}

function changeSince(entry: any, order: any, uploadId: string): string | null {
  if (order.codTracking?.status !== "received" || order.codTracking.batch !== uploadId) return "The COD status was changed since"
  const changed = (
    [
      ["totalAmount", "order total"],
      ["orderStatus", "order status"],
      ["shippingStatus", "shipping status"],
      ["paymentStatus", "payment status"],
    ] as const
  ).filter(([field]) => (order[field] ?? null) !== (entry[field] ?? null))
  return changed.length ? `The ${changed.map(([, label]) => label).join(" and ")} changed since` : null
}

export async function recentPayoutUploads(limit = 20): Promise<PayoutUpload[]> {
  const uploads: any[] = await CodPayoutUpload.find().select("-orders").sort({ _id: -1 }).limit(limit).lean()
  return uploads.map((upload) => ({
    id: String(upload._id),
    at: upload.createdAt.toISOString(),
    by: upload.by,
    crfIds: upload.crfIds,
    count: upload.count,
    amount: upload.amount,
    undone: upload.undoneAt ? { at: upload.undoneAt.toISOString(), by: upload.undoneBy, count: upload.undoneCount } : null,
  }))
}
