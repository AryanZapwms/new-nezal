"use client"

// Review notes in the details of an order in /admin/orders: what is open, a
// form to mark it as resolved, and how earlier ones were resolved.
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { INDIA_TIME_ZONE } from "@/lib/india-time"
import { REVIEW_NOTE_MAX, type ReviewRecord } from "@/lib/order-review"

export interface ReviewFields {
  needsReview?: boolean
  reviewNotes?: string[]
  reviewHistory?: ReviewRecord[]
}

const formatTime = (value: string | Date) =>
  new Date(value).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: INDIA_TIME_ZONE })

function Reasons({ reasons }: { reasons: string[] }) {
  return (
    <ul className="mt-1 list-disc pl-5 text-xs space-y-1">
      {reasons.map((reason, i) => (
        <li key={i} className="break-words">
          {reason}
        </li>
      ))}
    </ul>
  )
}

// Give it key={order._id}, so a half-written note never moves to another order
export function OrderReview({ order, onResolved }: { order: ReviewFields & { _id: string }; onResolved: (fields: ReviewFields) => void }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reasons = order.reviewNotes ?? []
  const history = order.reviewHistory ?? []

  const resolve = async (event: React.FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`/api/admin/orders/${order._id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note, reasons }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed to save")
      setOpen(false)
      setNote("")
      onResolved({ needsReview: data.needsReview, reviewNotes: data.reviewNotes, reviewHistory: data.reviewHistory })
    } catch (err: any) {
      setError(err.message || "Failed to save")
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      {(order.needsReview || reasons.length > 0) && (
        <div
          data-review={order.needsReview ? "open" : "notes"}
          className={`mb-3 rounded-lg border p-3 text-sm ${
            order.needsReview ? "border-amber-200 bg-amber-50 text-amber-900" : "border-gray-200 bg-white text-gray-700"
          }`}
        >
          <p className="font-medium">{order.needsReview ? "Needs review" : "Review notes"}</p>
          <Reasons reasons={reasons} />
          {order.needsReview && !open && (
            <Button size="sm" variant="outline" className="mt-3 h-8 border-amber-300 bg-white text-xs text-amber-900" onClick={() => setOpen(true)}>
              Mark as resolved
            </Button>
          )}
          {order.needsReview && open && (
            <form onSubmit={resolve} className="mt-3 space-y-2">
              <label className="block text-xs">
                How was this resolved? (required)
                <textarea
                  name="reviewNote"
                  required
                  rows={3}
                  maxLength={REVIEW_NOTE_MAX}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g. Refunded by bank transfer"
                  className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </label>
              <p className="text-xs">This only clears the flag. The order, payment, COD status and stock stay as they are.</p>
              {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={saving || !note.trim()} className="h-8 bg-emerald-700 text-xs hover:bg-emerald-800">
                  {saving ? "Saving..." : "Save as resolved"}
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={saving} className="h-8 border-gray-200 bg-white text-xs" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
      {history.length > 0 && (
        <div data-review="history" className="mb-3 rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-700">
          <p className="font-medium">Resolved reviews</p>
          <ul className="mt-1 space-y-3">
            {[...history].reverse().map((record, i) => (
              <li key={i} className="text-xs">
                <p className="break-words text-gray-900">{record.note}</p>
                <p className="break-words text-gray-500">{record.by}, {formatTime(record.at)}</p>
                {!!record.reasons?.length && <Reasons reasons={record.reasons} />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
