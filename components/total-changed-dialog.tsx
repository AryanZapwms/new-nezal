// components/total-changed-dialog.tsx
"use client"

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import type { ShownQuote } from "@/lib/checkout-quote"
import { sizeLabel } from "@/lib/size-label"

const rupees = (amount: number) => `₹${amount.toFixed(2)}`

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "text-base font-bold text-[#024a21]" : "text-sm text-[#222421]"}`}>
      <span className="min-w-0 break-words">{label}</span>
      <span className="flex-shrink-0">{value}</span>
    </div>
  )
}

/**
 * Shown when an order would cost something other than the total on the page
 * (a price, coupon or delivery rate changed). Nothing has been ordered: the
 * customer confirms the right total or goes back.
 */
export function TotalChangedDialog({
  quote,
  shownTotal,
  payOnline,
  onConfirm,
  onCancel,
}: {
  quote: ShownQuote | null
  shownTotal: number
  payOnline: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  if (!quote) return null
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onCancel() }}>
      <AlertDialogContent
        data-total-changed
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border-[#2d8116] bg-white sm:max-w-md"
      >
        <AlertDialogTitle className="text-lg font-semibold text-[#024a21]">Your total has changed</AlertDialogTitle>
        <AlertDialogDescription className="text-sm text-[#222421]">
          The page showed {rupees(shownTotal)}. The correct total is {rupees(quote.total)}.
          {quote.couponError ? ` ${quote.couponError}` : ""} Nothing has been ordered yet.
        </AlertDialogDescription>

        <div className="space-y-2 rounded-xl border border-[#2d8116]/30 bg-[#ebffe6] p-4">
          {quote.items.map((item, i) => (
            <Row
              key={i}
              label={`${item.quantity} × ${item.name}${item.size ? ` (${sizeLabel({ size: item.size, unit: item.unit })})` : ""}`}
              value={rupees(item.price * item.quantity)}
            />
          ))}
          {quote.discountAmount > 0 && <Row label={`Coupon (${quote.couponCode})`} value={`−${rupees(quote.discountAmount)}`} />}
          <Row label="Shipping Cost" value={quote.freeDelivery ? "FREE" : rupees(quote.shippingAmount)} />
          {quote.codCharge > 0 && <Row label="COD Handling Charge" value={rupees(quote.codCharge)} />}
          <div className="border-t border-[#2d8116]/30 pt-2">
            <Row label="Total" value={rupees(quote.total)} strong />
          </div>
        </div>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="h-11 rounded-xl border border-[#2d8116] px-4 text-sm font-semibold text-[#2d8116]"
          >
            Go back
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="h-11 rounded-xl bg-[#09813b] px-4 text-sm font-semibold text-white"
          >
            {payOnline ? "Pay" : "Place order for"} {rupees(quote.total)}
          </button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}
