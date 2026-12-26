"use client"

// "Unpaid COD" in /admin/orders: orders the courier collected the cash for
// more than X days ago, but which aren't marked as received (lib/cod-unpaid.ts).
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { formatDay } from "@/components/admin/cod-status"
import { readAnswer, rupees } from "@/components/admin/cod-payout"
import { DEFAULT_UNPAID_DAYS, MAX_UNPAID_DAYS } from "@/lib/cod-status"
import type { UnpaidOrder } from "@/lib/cod-unpaid"
import { indiaDayStart } from "@/lib/india-time"

const API = "/api/admin/orders/cod-unpaid"

interface Unpaid {
  days: number
  count: number
  amount: number
  orders: UnpaidOrder[]
}

const dayText = (day: string) => formatDay(indiaDayStart(day))

export function CodUnpaidDialog({ onClose }: { onClose: () => void }) {
  const [input, setInput] = useState(String(DEFAULT_UNPAID_DAYS))
  const [list, setList] = useState<Unpaid | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async (days: string) => {
    setLoading(true)
    setError(null)
    try {
      setList(await readAnswer(await fetch(`${API}?days=${encodeURIComponent(days)}`)))
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    load(String(DEFAULT_UNPAID_DAYS))
  }, [])

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-0 rounded-2xl p-0 sm:max-w-4xl" data-cod-unpaid>
        <DialogHeader className="border-b border-gray-100 px-6 py-4 pr-12">
          <DialogTitle>Unpaid COD</DialogTitle>
          <DialogDescription>Orders with COD status Collected that Shiprocket hasn't paid us for yet.</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          <form
            onSubmit={(event) => { event.preventDefault(); load(input) }}
            className="flex flex-wrap items-end gap-3"
          >
            <label className="text-xs text-gray-600">
              Collected more than this many days ago
              <input
                type="number"
                name="unpaidDays"
                required
                min={0}
                max={MAX_UNPAID_DAYS}
                step={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                className="mt-1 block h-10 w-32 rounded-lg border border-gray-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </label>
            <Button type="submit" variant="outline" disabled={loading} className="h-10">{loading ? "Loading..." : "Show"}</Button>
            {!!list?.count && (
              <Button asChild variant="outline" className="ml-auto h-10">
                <a href={`${API}?days=${list.days}&format=csv`} download>Export CSV</a>
              </Button>
            )}
          </form>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}

          {list && (
            <>
              <p className="text-sm text-gray-900" data-unpaid-total>
                <span className="text-lg font-bold tabular-nums">{rupees(list.amount)}</span>{" "}
                from {list.count.toLocaleString("en-IN")} {list.count === 1 ? "order" : "orders"} collected more than {list.days} {list.days === 1 ? "day" : "days"} ago
              </p>
              {list.count > 0 && (
                <div className="overflow-x-auto rounded-xl border border-gray-200">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-left text-xs text-gray-500">
                      <tr>
                        {["Order", "Placed on", "Collected on", "Days ago", "AWB", "Courier"].map((heading) => (
                          <th key={heading} className="px-3 py-2 font-medium">{heading}</th>
                        ))}
                        <th className="px-3 py-2 text-right font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.orders.map((order) => (
                        <tr key={order.id} data-unpaid={order.orderNumber} className="border-t border-gray-100">
                          <td className="px-3 py-2 font-mono text-xs">{order.orderNumber}</td>
                          <td className="whitespace-nowrap px-3 py-2">{dayText(order.placedOn)}</td>
                          <td className="whitespace-nowrap px-3 py-2">{order.collectedOn ? dayText(order.collectedOn) : "Not known"}</td>
                          <td className="px-3 py-2 tabular-nums">{order.days ?? ""}</td>
                          <td className="px-3 py-2 text-xs">{order.awb ?? "None"}</td>
                          <td className="px-3 py-2 text-xs">{order.courier ?? ""}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{rupees(order.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {list.count > list.orders.length && (
                <p className="text-xs text-gray-500">Showing the {list.orders.length} oldest. The CSV has all {list.count.toLocaleString("en-IN")}.</p>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
