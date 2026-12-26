"use client"

// "Upload COD payout" in /admin/orders: choose Shiprocket's file, check the
// preview, then mark the chosen orders as received. Nothing is saved until the
// last step, and the server checks every order again (lib/cod-payout.ts).
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { formatDay, formatTime } from "@/components/admin/cod-status"
import { COD_LABELS } from "@/lib/cod-status"
import {
  MAX_PAYOUT_FILE_BYTES,
  MAX_PAYOUT_NOTE,
  PAYOUT_GROUPS,
  PAYOUT_GROUP_LABELS,
  type PayoutGroup,
  type PayoutPreview,
  type PayoutRow,
  type PayoutSaved,
  type PayoutSkipped,
  type PayoutUpload,
} from "@/lib/cod-payout-groups"
import { indiaDayStart } from "@/lib/india-time"

const API = "/api/admin/orders/cod-payout"
/** Rows shown at first in each group; a file can have thousands */
const PAGE = 100

const GROUP_HELP: Record<PayoutGroup, string> = {
  ready: "COD orders not received yet, with the right amount. These are selected.",
  amount_differs: "The amount is more than ₹1 away from the order total. Choose one by one, with a note.",
  received: "Nothing to do.",
  returned: "Nothing to collect according to our records. Check these with Shiprocket.",
  adjustment: "Shiprocket changed what it paid for these. Check them by hand.",
  repeated: "The same order is in the file more than once.",
  not_cod: "The order was paid online.",
  not_found: "The Order Id is not one of ours.",
  check: "Something in the row is missing or doesn't match the order.",
}

export const rupees = (amount: number) =>
  `₹${amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const ordersText = (count: number) => `${count.toLocaleString("en-IN")} ${count === 1 ? "order" : "orders"}`
const dayText = (day: string) => formatDay(indiaDayStart(day))

/** The answer as JSON, or an error with a message for the admin */
export async function readAnswer(res: Response) {
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) {
    throw new Error(data?.error || (res.status === 413 ? "The file is too large" : "The server didn't answer. Try again."))
  }
  return data
}

function Skipped({ skipped }: { skipped: PayoutSkipped[] }) {
  if (!skipped.length) return null
  return (
    <div className="mt-2">
      <p className="font-medium">Not changed ({skipped.length}):</p>
      <ul className="mt-1 max-h-40 overflow-y-auto list-disc pl-5 text-xs space-y-0.5">
        {skipped.map((s) => (
          <li key={s.id} className="break-words">{s.orderNumber || s.id}: {s.reason}</li>
        ))}
      </ul>
    </div>
  )
}

export function CodPayoutDialog({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<PayoutPreview | null>(null)
  // Ready orders are selected unless unticked; the others only once ticked
  const [unticked, setUnticked] = useState<Set<string>>(new Set())
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<PayoutSaved | null>(null)

  const chosen = (preview?.rows ?? []).filter(
    (row) => (row.group === "ready" && !unticked.has(row.orderId)) || (row.group === "amount_differs" && row.orderId in notes)
  )
  const chosenTotal = chosen.reduce((sum, row) => sum + Math.round((row.amount ?? 0) * 100), 0) / 100
  const noteMissing = chosen.some((row) => row.group === "amount_differs" && !notes[row.orderId].trim())

  const reset = () => {
    setPreview(null)
    setUnticked(new Set())
    setNotes({})
    setError(null)
    setResult(null)
  }

  const send = async (fields: Record<string, string>) => {
    const form = new FormData()
    form.set("file", file!)
    for (const [name, value] of Object.entries(fields)) form.set(name, value)
    return readAnswer(await fetch(API, { method: "POST", body: form }))
  }

  const run = async (step: "reading" | "saving", work: () => Promise<void>) => {
    setBusy(step)
    setError(null)
    try {
      await work()
    } catch (err: any) {
      setError(err.message || "Something went wrong")
    } finally {
      setBusy(null)
    }
  }

  const check = (event: React.FormEvent) => {
    event.preventDefault()
    if (!file) return setError("Choose a file")
    if (file.size > MAX_PAYOUT_FILE_BYTES) return setError(`The file can be at most ${MAX_PAYOUT_FILE_BYTES / 1024 / 1024} MB`)
    setResult(null)
    run("reading", async () => setPreview(await send({ action: "preview" })))
  }

  const save = () =>
    run("saving", async () => {
      const choices = chosen.map((row) => ({ id: row.orderId, ...(row.group === "amount_differs" && { note: notes[row.orderId] }) }))
      try {
        setResult(await send({ action: "save", fileHash: preview!.fileHash, choices: JSON.stringify(choices) }))
        setPreview(null)
      } finally {
        // Even after an error: some orders may have been marked before it
        onChanged()
      }
    })

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-0 rounded-2xl p-0 sm:max-w-5xl" data-cod-payout>
        <DialogHeader className="border-b border-gray-100 px-6 py-4 pr-12">
          <DialogTitle>Upload COD payout</DialogTitle>
          <DialogDescription>
            {preview ? "Check the orders below. Nothing is saved yet." : "Marks COD orders as Received from Shiprocket's payout file (.xls, .xlsx or .csv)."}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {result && (
            <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              <p className="font-medium">
                {result.saved.count ? `${ordersText(result.saved.count)} marked as received, ${rupees(result.saved.amount)}.` : "No orders were changed."}
              </p>
              <Skipped skipped={result.skipped} />
            </div>
          )}

          {!preview && (
            <>
              <form onSubmit={check} className="flex flex-wrap items-end gap-3">
                <label className="min-w-0 flex-1 text-xs text-gray-600">
                  Payout file
                  <input
                    type="file"
                    name="payoutFile"
                    accept=".xls,.xlsx,.csv"
                    onChange={(e) => { setFile(e.target.files?.[0] ?? null); reset() }}
                    className="mt-1 block w-full rounded-lg border border-gray-300 p-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-1 file:text-sm"
                  />
                </label>
                <Button type="submit" disabled={!file || !!busy} className="h-11 bg-emerald-700 hover:bg-emerald-800">
                  {busy === "reading" ? "Reading..." : "Show preview"}
                </Button>
              </form>
              <EarlierUploads key={result?.uploadId ?? "none"} onChanged={onChanged} />
            </>
          )}

          {preview && (
            <Preview
              preview={preview}
              unticked={unticked}
              setUnticked={setUnticked}
              notes={notes}
              setNotes={setNotes}
              disabled={!!busy}
            />
          )}
        </div>

        {(preview || error) && (
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-gray-100 px-6 py-4">
            {error && <p role="alert" className="w-full text-sm text-red-600">{error}</p>}
            {preview && (
              <>
                <p className="mr-auto text-sm font-medium text-gray-900" data-payout-selected>
                  {ordersText(chosen.length)} selected, {rupees(chosenTotal)}
                  {noteMissing && <span className="block text-xs font-normal text-amber-700">Write a note for each order whose amount differs</span>}
                </p>
                <Button variant="outline" disabled={!!busy} onClick={reset}>Back</Button>
                <Button disabled={!chosen.length || noteMissing || !!busy} onClick={save} className="bg-emerald-700 hover:bg-emerald-800">
                  {busy === "saving" ? "Saving..." : `Mark ${ordersText(chosen.length)} received`}
                </Button>
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

const TH = "px-3 py-2 text-left font-medium"
const TD = "px-3 py-2 align-top"
const NUM = "text-right tabular-nums whitespace-nowrap"

interface Selection {
  unticked: Set<string>
  setUnticked: (ids: Set<string>) => void
  notes: Record<string, string>
  setNotes: (notes: Record<string, string>) => void
  disabled: boolean
}

function Preview({ preview, ...selection }: { preview: PayoutPreview } & Selection) {
  const groups = PAYOUT_GROUPS.filter((group) => preview.groups[group].count)
  return (
    <>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section>
          <h3 className="text-sm font-semibold text-gray-900">Groups</h3>
          <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200">
            <table className="w-full text-sm" data-payout-groups>
              <tbody>
                {PAYOUT_GROUPS.map((group) => (
                  <tr key={group} data-group-total={group} className={`border-b border-gray-100 ${preview.groups[group].count ? "" : "text-gray-400"}`}>
                    <td className={TD}>{PAYOUT_GROUP_LABELS[group]}</td>
                    <td className={`${TD} ${NUM}`}>{preview.groups[group].count}</td>
                    <td className={`${TD} ${NUM}`}>{rupees(preview.groups[group].amount)}</td>
                  </tr>
                ))}
                <tr className="bg-gray-50 font-semibold">
                  <td className={TD}>Whole file</td>
                  <td className={`${TD} ${NUM}`}>{preview.total.count}</td>
                  <td className={`${TD} ${NUM}`}>{rupees(preview.total.amount)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="min-w-0">
          <h3 className="text-sm font-semibold text-gray-900">Payouts ({preview.payouts.length})</h3>
          <div className="mt-2 max-h-[380px] overflow-auto rounded-xl border border-gray-200">
            <table className="w-full text-sm" data-payout-list>
              <thead className="sticky top-0 bg-gray-50 text-xs text-gray-500">
                <tr>
                  <th className={TH}>CRF ID</th>
                  <th className={TH}>Paid on, UTR</th>
                  <th className={`${TH} text-right`}>Orders</th>
                  <th className={`${TH} text-right`}>Total</th>
                  <th className={TH}>In each group</th>
                </tr>
              </thead>
              <tbody>
                {preview.payouts.map((payout) => (
                  <tr key={payout.crfId} data-payout={payout.crfId} className="border-t border-gray-100">
                    <td className={`${TD} font-medium`}>{payout.crfId || "None"}</td>
                    <td className={`${TD} text-xs`}>
                      {payout.days.map(dayText).join(", ") || "No date"}
                      <span className="block break-all text-gray-500">{payout.utrs.join(", ") || "No UTR"}</span>
                    </td>
                    <td className={`${TD} ${NUM}`}>{payout.count}</td>
                    <td className={`${TD} ${NUM}`}>{rupees(payout.amount)}</td>
                    <td className={`${TD} text-xs`}>
                      {PAYOUT_GROUPS.filter((group) => payout.groups[group]).map((group) => (
                        <span key={group} className="block whitespace-nowrap">
                          {PAYOUT_GROUP_LABELS[group]}: {payout.groups[group]!.count}, {rupees(payout.groups[group]!.amount)}
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {groups.map((group) => (
        <GroupRows key={group} group={group} rows={preview.rows.filter((row) => row.group === group)} {...selection} />
      ))}
    </>
  )
}

function GroupRows({ group, rows, unticked, setUnticked, notes, setNotes, disabled }: { group: PayoutGroup; rows: PayoutRow[] } & Selection) {
  const [shown, setShown] = useState(PAGE)
  const canChoose = group === "ready" || group === "amount_differs"

  const isChosen = (id: string) => (group === "ready" ? !unticked.has(id) : id in notes)
  const choose = (id: string, on: boolean) => {
    if (group === "ready") {
      const next = new Set(unticked)
      if (on) next.delete(id)
      else next.add(id)
      setUnticked(next)
    } else {
      const { [id]: _removed, ...rest } = notes
      setNotes(on ? { ...rest, [id]: "" } : rest)
    }
  }

  return (
    <details open={canChoose} className="rounded-xl border border-gray-200" data-group={group}>
      <summary className="cursor-pointer px-4 py-3 text-sm">
        <span className="font-semibold text-gray-900">{PAYOUT_GROUP_LABELS[group]} ({rows.length})</span>
        <span className="ml-2 text-gray-500">{GROUP_HELP[group]}</span>
      </summary>
      <div className="overflow-x-auto border-t border-gray-100">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              {canChoose && (
                <th className={`${TH} w-10`}>
                  {group === "ready" && (
                    <input
                      type="checkbox"
                      aria-label="Select all ready orders"
                      className="h-4 w-4 accent-emerald-700"
                      disabled={disabled}
                      checked={rows.every((row) => !unticked.has(row.orderId))}
                      onChange={(e) => setUnticked(new Set(e.target.checked ? [] : rows.map((row) => row.orderId)))}
                    />
                  )}
                </th>
              )}
              <th className={TH}>Row</th>
              <th className={TH}>Order</th>
              <th className={TH}>AWB</th>
              <th className={TH}>CRF ID</th>
              <th className={TH}>Paid on</th>
              <th className={`${TH} text-right`}>In the file</th>
              <th className={`${TH} text-right`}>Order total</th>
              <th className={TH}>COD status</th>
              {group !== "ready" && <th className={TH}>{group === "amount_differs" ? "Difference and note" : "Reason"}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((row) => (
              <tr key={row.row} data-payout-row={row.orderId} className="border-t border-gray-100">
                {canChoose && (
                  <td className={TD}>
                    <input
                      type="checkbox"
                      aria-label={`Select order ${row.orderNumber}`}
                      className="h-4 w-4 accent-emerald-700"
                      disabled={disabled}
                      checked={isChosen(row.orderId)}
                      onChange={(e) => choose(row.orderId, e.target.checked)}
                    />
                  </td>
                )}
                <td className={`${TD} text-xs text-gray-500`}>{row.row}</td>
                <td className={`${TD} font-mono text-xs ${row.orderNumber ? "whitespace-nowrap" : "break-all"}`}>{row.orderNumber || row.orderId || "None"}</td>
                <td className={`${TD} text-xs`}>{row.awb || "None"}</td>
                <td className={`${TD} text-xs`}>
                  {row.crfId || "None"}
                  {row.linkedCrfIds && <span className="block text-gray-500">Linked: {row.linkedCrfIds}</span>}
                </td>
                <td className={`${TD} whitespace-nowrap text-xs`}>{row.day ? dayText(row.day) : "None"}</td>
                <td className={`${TD} ${NUM}`}>{row.amount === null ? "None" : rupees(row.amount)}</td>
                <td className={`${TD} ${NUM}`}>{row.orderTotal === null ? "" : rupees(row.orderTotal)}</td>
                <td className={`${TD} whitespace-nowrap text-xs`}>{row.state ? COD_LABELS[row.state] : ""}</td>
                {group !== "ready" && (
                  <td className={`${TD} min-w-[200px] text-xs text-gray-600`}>
                    {row.reason}
                    {group === "amount_differs" && row.orderId in notes && (
                      <input
                        type="text"
                        autoFocus
                        maxLength={MAX_PAYOUT_NOTE}
                        disabled={disabled}
                        aria-label={`Note for order ${row.orderNumber}`}
                        placeholder="Why is this right?"
                        value={notes[row.orderId]}
                        onChange={(e) => setNotes({ ...notes, [row.orderId]: e.target.value })}
                        className="mt-1 h-8 w-full rounded-md border border-gray-300 px-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > shown && (
        <button type="button" onClick={() => setShown(shown + 5 * PAGE)} className="w-full border-t border-gray-100 py-2 text-sm font-medium text-emerald-700 hover:bg-gray-50">
          Showing {shown} of {rows.length}. Show more
        </button>
      )}
    </details>
  )
}

function EarlierUploads({ onChanged }: { onChanged: () => void }) {
  const [uploads, setUploads] = useState<PayoutUpload[] | null>(null)
  const [asking, setAsking] = useState<string | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [undone, setUndone] = useState<{ undone: number; skipped: PayoutSkipped[] } | null>(null)

  const load = async () => {
    try {
      setUploads((await readAnswer(await fetch(API))).uploads)
    } catch (err: any) {
      setError(err.message)
    }
  }
  useEffect(() => {
    load()
  }, [])

  const undo = async (uploadId: string) => {
    setUndoing(true)
    setError(null)
    setUndone(null)
    try {
      setUndone(
        await readAnswer(
          await fetch(`${API}/undo`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uploadId }) })
        )
      )
    } catch (err: any) {
      setError(err.message)
    } finally {
      setUndoing(false)
      setAsking(null)
      onChanged()
      await load()
    }
  }

  return (
    <section data-payout-uploads>
      <h3 className="text-sm font-semibold text-gray-900">Earlier uploads</h3>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      {undone && (
        <div role="status" className="mt-2 rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
          <p>{undone.undone ? `${ordersText(undone.undone)} changed back.` : "No orders were changed back."}</p>
          <Skipped skipped={undone.skipped} />
        </div>
      )}
      {!uploads ? (
        !error && <p className="mt-2 text-sm text-gray-500">Loading...</p>
      ) : !uploads.length ? (
        <p className="mt-2 text-sm text-gray-500">No payout has been uploaded yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200">
          {uploads.map((upload) => (
            <li key={upload.id} data-upload={upload.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-gray-900">{ordersText(upload.count)}, {rupees(upload.amount)}</p>
                <p className="break-words text-xs text-gray-500">
                  {formatTime(upload.at)}, {upload.by}. CRF {upload.crfIds.slice(0, 5).join(", ")}
                  {upload.crfIds.length > 5 ? ` and ${upload.crfIds.length - 5} more` : ""}
                </p>
                {upload.undone && (
                  <p className="text-xs text-amber-700">
                    Undone for {ordersText(upload.undone.count)} on {formatTime(upload.undone.at)} by {upload.undone.by}
                  </p>
                )}
              </div>
              {!upload.undone &&
                (asking === upload.id ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-gray-600">Undo {ordersText(upload.count)}? Any that changed since are left as they are.</span>
                    <Button size="sm" variant="outline" disabled={undoing} onClick={() => setAsking(null)}>No</Button>
                    <Button size="sm" disabled={undoing} className="bg-rose-600 hover:bg-rose-700" onClick={() => undo(upload.id)}>
                      {undoing ? "Undoing..." : "Yes, undo"}
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" disabled={undoing} onClick={() => setAsking(upload.id)}>Undo upload</Button>
                ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
