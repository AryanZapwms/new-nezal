// lib/cod-payout-groups.ts
//
// What the COD payout upload in /admin/orders shows. Safe to import in the
// browser; the file is read in lib/cod-payout-file.ts and the rules are in
// lib/cod-payout.ts.
import type { CodState } from "@/lib/cod-status"

export const PAYOUT_GROUPS = [
  "ready",
  "amount_differs",
  "received",
  "returned",
  "adjustment",
  "repeated",
  "not_cod",
  "not_found",
  "check",
] as const
export type PayoutGroup = (typeof PAYOUT_GROUPS)[number]

export const PAYOUT_GROUP_LABELS: Record<PayoutGroup, string> = {
  ready: "Ready",
  amount_differs: "Amount differs",
  received: "Already received",
  returned: "Returned or cancelled",
  adjustment: "Has an adjustment",
  repeated: "Repeated in the file",
  not_cod: "Not a COD order",
  not_found: "Order not found",
  check: "Needs checking",
}

export const MAX_PAYOUT_FILE_BYTES = 5 * 1024 * 1024
export const MAX_PAYOUT_ROWS = 5000
export const MAX_PAYOUT_NOTE = 300

export interface PayoutRow {
  /** Row number in the sheet */
  row: number
  orderId: string
  orderNumber: string | null
  crfId: string
  awb: string
  utr: string
  /** Order Value in the file; null if it can't be read */
  amount: number | null
  /** Our order total */
  orderTotal: number | null
  state: CodState | null
  /** Remittance date, "YYYY-MM-DD" */
  day: string | null
  linkedCrfIds: string
  group: PayoutGroup
  /** Why it is in that group */
  reason: string | null
}

export interface PayoutTotal {
  count: number
  amount: number
}

export interface PayoutSummary extends PayoutTotal {
  crfId: string
  days: string[]
  utrs: string[]
  groups: Partial<Record<PayoutGroup, PayoutTotal>>
}

export interface PayoutPreview {
  fileHash: string
  rows: PayoutRow[]
  total: PayoutTotal
  groups: Record<PayoutGroup, PayoutTotal>
  payouts: PayoutSummary[]
}

export interface PayoutSkipped {
  id: string
  orderNumber: string | null
  reason: string
}

export interface PayoutSaved {
  /** null if nothing was saved */
  uploadId: string | null
  saved: PayoutTotal
  skipped: PayoutSkipped[]
}

export interface PayoutUpload extends PayoutTotal {
  id: string
  at: string
  by: string
  crfIds: string[]
  undone: { at: string; by: string; count: number } | null
}
