"use client"

// COD status in /admin/orders: the table cell, the block in the order's
// details, and the dialog that marks money as received or takes that back.
// The rules are checked again on the server (lib/cod-tracking.ts).
import { useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { COD_LABELS, codStateOf, type CodOrderFields, type CodState } from "@/lib/cod-status"
import { INDIA_TIME_ZONE, indiaDay } from "@/lib/india-time"

export type CodAction = "receive" | "undo"

export interface CodOrder extends CodOrderFields {
  _id: string
  orderNumber?: string
  totalAmount: number
  orderStatus?: string
  shippingStatus?: string
}

const BADGE: Record<CodState, string> = {
  to_collect: "bg-amber-50 text-amber-800 border-amber-200",
  collected: "bg-blue-50 text-blue-700 border-blue-200",
  received: "bg-emerald-50 text-emerald-700 border-emerald-200",
  returned: "bg-rose-50 text-rose-700 border-rose-200",
  not_set: "bg-gray-50 text-gray-600 border-gray-200",
}

export const formatDay = (value: string | Date) =>
  new Date(value).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: INDIA_TIME_ZONE })
export const formatTime = (value: string | Date) =>
  new Date(value).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: INDIA_TIME_ZONE })
const stateLabel = (state?: string | null) => COD_LABELS[(state || "not_set") as CodState] ?? state

export function canReceiveCod(order: CodOrder): boolean {
  const state = codStateOf(order)
  if (state === "to_collect" || state === "collected") return true
  return (
    state === "not_set" &&
    order.orderStatus !== "cancelled" &&
    !["cancelled", "rto_initiated", "rto_delivered"].includes(order.shippingStatus ?? "")
  )
}

function CodBadge({ state }: { state: CodState }) {
  return <Badge data-cod-state={state} className={`text-xs whitespace-nowrap ${BADGE[state]}`}>{COD_LABELS[state]}</Badge>
}

function ActionButton({ order, onAction }: { order: CodOrder; onAction: (action: CodAction) => void }) {
  const action = canReceiveCod(order) ? "receive" : codStateOf(order) === "received" ? "undo" : null
  if (!action) return null
  return (
    <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onAction(action)}>
      {action === "receive" ? "Mark received" : "Undo"}
    </Button>
  )
}

export function CodStatusCell({ order, onAction }: { order: CodOrder; onAction: (action: CodAction) => void }) {
  const state = codStateOf(order)
  if (!state) return <span className="text-xs text-gray-400">Prepaid</span>
  const { receivedOn, reference } = order.codTracking ?? {}
  return (
    <div className="space-y-1.5">
      <CodBadge state={state} />
      {state === "received" && receivedOn && <p className="text-xs text-gray-600 whitespace-nowrap">{formatDay(receivedOn)}</p>}
      {state === "received" && reference && <p className="max-w-[140px] truncate text-xs text-gray-500" title={reference}>Ref: {reference}</p>}
      <div><ActionButton order={order} onAction={onAction} /></div>
    </div>
  )
}

export function CodDetails({ order, onAction }: { order: CodOrder; onAction: (action: CodAction) => void }) {
  const state = codStateOf(order)
  if (!state) return null
  const tracking = order.codTracking ?? {}
  return (
    <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl" data-cod-details>
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">COD money</h3>
        <CodBadge state={state} />
        <ActionButton order={order} onAction={onAction} />
      </div>
      {state === "received" && (
        <p className="mt-2 text-sm text-gray-700 break-words">
          Received on {tracking.receivedOn ? formatDay(tracking.receivedOn) : "N/A"}
          {tracking.reference ? `, reference ${tracking.reference}` : ""}, confirmed by {tracking.receivedBy}
          {tracking.crfId ? `. Shiprocket payout ${tracking.crfId}: ₹${(tracking.receivedAmount ?? 0).toFixed(2)}` : ""}
          {tracking.receivedNote ? `. Note: ${tracking.receivedNote}` : ""}
        </p>
      )}
      {!!tracking.history?.length && (
        <ul className="mt-3 space-y-1 border-t border-gray-200 pt-3 text-xs text-gray-600">
          {tracking.history.map((entry, i) => (
            <li key={i} className="break-words">
              {formatTime(entry.at)}: {entry.from ? `${stateLabel(entry.from)} to ` : ""}{stateLabel(entry.to)}, {entry.by}
              {entry.receivedOn ? `, money received ${formatDay(entry.receivedOn)}` : ""}
              {entry.reference ? `, reference ${entry.reference}` : ""}
              {entry.crfId ? `, payout ${entry.crfId}, ₹${(entry.amount ?? 0).toFixed(2)}` : ""}
              {entry.note ? `, note: ${entry.note}` : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function CodActionDialog({
  action,
  orders,
  onClose,
  onDone,
}: {
  action: CodAction
  orders: CodOrder[]
  onClose: () => void
  onDone: (message: string) => void
}) {
  const today = indiaDay(new Date())
  const [date, setDate] = useState(today)
  const [reference, setReference] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const receive = action === "receive"
  const total = orders.reduce((sum, order) => sum + (order.totalAmount || 0), 0)
  const notDelivered = orders.filter((order) => codStateOf(order) !== "collected").length

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const res = await fetch("/api/admin/orders/cod-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, orderIds: orders.map((order) => order._id), ...(receive && { date, reference }) }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed to update the COD status")
      const skipped: { id: string; orderNumber: string | null; reason: string }[] = data.skipped
      onDone(
        `${data.updated.length} ${data.updated.length === 1 ? "order" : "orders"} ${receive ? "marked as received" : "changed back"}.` +
          (skipped.length ? ` Not changed: ${skipped.map((s) => `${s.orderNumber || s.id} (${s.reason})`).join(", ")}.` : "")
      )
    } catch (err: any) {
      setError(err.message || "Failed to update the COD status")
      setSaving(false)
    }
  }

  const inputClass = "mt-1 h-10 w-full rounded-lg border border-gray-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle>{receive ? "Mark COD money as received" : "Undo received"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-gray-600">
            {orders.length === 1 ? `Order ${orders[0].orderNumber || orders[0]._id}` : `${orders.length} orders`}, ₹{total.toFixed(2)}.{" "}
            {receive
              ? "Confirm that Shiprocket has paid you this money."
              : "The date and reference are removed, and the orders go back to their earlier COD status."}
          </p>
          {receive && notDelivered > 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              {notDelivered === orders.length ? (orders.length === 1 ? "This order is" : "These orders are") : `${notDelivered} of these ${notDelivered === 1 ? "is" : "are"}`}{" "}
              not shown as delivered by Shiprocket yet. Continue only if the money has arrived.
            </p>
          )}
          {receive && (
            <>
              <label className="block text-xs text-gray-600">
                Date received
                <input type="date" name="codDate" required max={today} value={date} onChange={(e) => setDate(e.target.value)} className={inputClass} />
              </label>
              <label className="block text-xs text-gray-600">
                Reference (optional)
                <input type="text" name="codReference" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Remittance or bank reference" className={inputClass} />
              </label>
            </>
          )}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving} className="bg-emerald-700 hover:bg-emerald-800">
              {saving ? "Saving..." : receive ? "Mark received" : "Undo received"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
