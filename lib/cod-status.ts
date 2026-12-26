// lib/cod-status.ts
//
// Where the cash of a COD order is. Separate from paymentStatus, whose meaning
// is unchanged. Safe to import in the browser; the updates are in
// lib/cod-tracking.ts.
//
//   to_collect  the order is placed
//   collected   Shiprocket reported it delivered, so the courier has the cash
//   received    an admin confirmed that Shiprocket paid us
//   returned    returned or cancelled: nothing to collect
//
// Orders from before this field have no status and are shown as "Not set".

export const COD_STATUSES = ["to_collect", "collected", "received", "returned"] as const
export type CodStatus = (typeof COD_STATUSES)[number]
export type CodState = CodStatus | "not_set"
export const COD_STATES: readonly CodState[] = [...COD_STATUSES, "not_set"]

export const COD_LABELS: Record<CodState, string> = {
  to_collect: "To collect",
  collected: "Collected",
  received: "Received",
  returned: "Returned / cancelled",
  not_set: "Not set",
}

export interface CodHistoryEntry {
  from?: string | null
  to: string
  at: string | Date
  by: string
  receivedOn?: string | Date | null
  reference?: string | null
  crfId?: string | null
  amount?: number | null
  note?: string | null
}

export interface CodTracking {
  status?: string | null
  collectedAt?: string | Date | null
  returnedAt?: string | Date | null
  receivedOn?: string | Date | null
  reference?: string | null
  receivedBy?: string | null
  receivedAt?: string | Date | null
  receivedFrom?: string | null
  crfId?: string | null
  receivedAmount?: number | null
  receivedNote?: string | null
  history?: CodHistoryEntry[] | null
}

export interface CodOrderFields {
  paymentMethod?: string | null
  paymentStatus?: string | null
  shiprocketPaymentType?: string | null
  codCharge?: number | null
  codTracking?: CodTracking | null
}

const CHECKOUT = "shiprocket_checkout"

/**
 * Whether cash is due on delivery. Shiprocket Checkout orders all have the
 * same paymentMethod, so their payment type decides; ones from before that was
 * saved count as COD by the same rule as resolveShiprocketPaymentMethod
 * (lib/shiprocket.ts): unpaid with a COD charge. A checkout that failed was
 * never placed. Keep COD_ORDER_FILTER below in step.
 */
export function isCodOrder(order: CodOrderFields): boolean {
  if (order.paymentMethod === "cod") return true
  if (order.paymentMethod !== CHECKOUT) return false
  if (order.shiprocketPaymentType === "cod") return order.paymentStatus !== "failed" || !!order.codTracking?.status
  if (order.shiprocketPaymentType) return false
  return (order.codCharge ?? 0) > 0 && !["completed", "failed", "refunded"].includes(order.paymentStatus ?? "")
}

/** isCodOrder as a database filter. */
export const COD_ORDER_FILTER = {
  $or: [
    { paymentMethod: "cod" },
    {
      paymentMethod: CHECKOUT,
      shiprocketPaymentType: "cod",
      $or: [{ paymentStatus: { $ne: "failed" } }, { "codTracking.status": { $ne: null } }],
    },
    {
      paymentMethod: CHECKOUT,
      shiprocketPaymentType: null,
      codCharge: { $gt: 0 },
      paymentStatus: { $nin: ["completed", "failed", "refunded"] },
    },
  ],
}

/** The COD state to show, or null for a prepaid order. */
export function codStateOf(order: CodOrderFields): CodState | null {
  if (!isCodOrder(order)) return null
  return (order.codTracking?.status as CodStatus | undefined) || "not_set"
}

/** Database filter for the orders in one COD state. */
export function codStateFilter(state: CodState) {
  return { $and: [COD_ORDER_FILTER, { "codTracking.status": state === "not_set" ? null : state }] }
}

/**
 * Whether we (or the courier) have the customer's money. "unknown" for a
 * customer's return: they may have paid cash before the delivery was reported.
 * Use it before telling anyone that no payment was collected.
 */
export function paymentTaken(
  order: CodOrderFields & { orderStatus?: string | null; shippingStatus?: string | null; cancellation?: { type?: string | null } | null }
): "yes" | "no" | "unknown" {
  if (order.paymentStatus === "completed" || order.paymentStatus === "refunded") return "yes"
  if (!isCodOrder(order)) return "no"
  if (order.codTracking?.status === "collected" || order.codTracking?.status === "received") return "yes"
  if (order.orderStatus === "delivered" || order.shippingStatus === "delivered") return "yes"
  return order.cancellation?.type === "return" ? "unknown" : "no"
}

/** Database filter for COD orders nobody has paid for. Delivered ones are up to the caller. */
export const UNPAID_COD_FILTER = {
  $and: [
    COD_ORDER_FILTER,
    { paymentStatus: { $nin: ["completed", "refunded"] }, "codTracking.status": { $nin: ["collected", "received"] } },
  ],
}

/** The unpaid list: orders collected more than this many days ago but not received. */
export const DEFAULT_UNPAID_DAYS = 14
export const MAX_UNPAID_DAYS = 365

/** The field for a COD order that has just been placed. */
export function newCodTracking(now = new Date()) {
  return { status: "to_collect" as const, history: [{ from: null, to: "to_collect", at: now, by: "Order placed" }] }
}
