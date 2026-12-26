// lib/order-review.ts
//
// The "Needs review" flag of an order. needsReview and reviewNotes hold what is
// open now. When an admin resolves it (app/api/admin/orders/[id]/review), the
// reasons move to reviewHistory. Safe to import in the browser.

export interface ReviewRecord {
  /** Why it was flagged, and other notes from that time */
  reasons?: string[]
  /** The admin's note, email and time */
  note: string
  by: string
  at: string | Date
}

export const REVIEW_NOTE_MAX = 500

export const CUSTOMER_CANCELLED_PAID_NOTE = "Customer cancelled, refund needed"
