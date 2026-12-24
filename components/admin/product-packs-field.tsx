"use client"

// "Packs" section of the admin product form. A pack is an extra entry at the
// end of sizes[] (lib/product-packs.ts). Every check and price here comes from
// prepareSizesForSave, the same function the server runs on save, so the
// preview shows exactly what will be saved.

import { useEffect, useMemo, useState } from "react"
import { Eye, EyeOff, Pencil, X } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { PackCards } from "@/components/pack-cards"
import type { Size } from "@/components/admin/size-form"
import {
  PACK_LABEL_MAX,
  PACK_MAX,
  PACK_MIN,
  PACK_OFFER_MAX,
  PACK_PERCENT_MAX,
  buildPackOptions,
  defaultPackWeight,
  isHiddenSize,
  isPackSize,
  packName,
  percentOffOf,
  prepareSizesForSave,
  removeUnsavedSize,
  shopperSizesWithIndex,
} from "@/lib/product-packs"

const inputCls = "bg-white border-gray-200 focus-visible:ring-emerald-500"
const labelCls = "text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1.5 block"
const selectCls =
  "w-full px-3 py-2 border border-gray-200 rounded-lg bg-white text-gray-900 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:bg-gray-50 disabled:text-gray-500"

export const PACK_OFFER_WARNING = "Only add an offer that customers really get at checkout. Test it first."

interface Draft {
  packBaseIndex: number | ""
  packOf: number
  packPricing: "percent" | "price"
  packPercentOff: string
  finalPrice: string
  packLabel: string
  packOffer: string
  stock: string
  sku: string
  weight: string
  weightTouched: boolean
  length: string
  breadth: string
  height: string
  visible: boolean
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v))

function emptyDraft(baseIndex: number | ""): Draft {
  return {
    packBaseIndex: baseIndex,
    packOf: 2,
    packPricing: "percent",
    packPercentOff: "",
    finalPrice: "",
    packLabel: "",
    packOffer: "",
    stock: "",
    sku: "",
    weight: "",
    weightTouched: false,
    length: "",
    breadth: "",
    height: "",
    visible: true,
  }
}

function draftOf(size: Size): Draft {
  return {
    packBaseIndex: size.packBaseIndex ?? "",
    packOf: size.packOf ?? 2,
    packPricing: size.packPricing === "price" ? "price" : "percent",
    packPercentOff: str(size.packPercentOff),
    finalPrice: size.packPricing === "price" ? str(size.discountPrice) : "",
    packLabel: size.packLabel ?? "",
    packOffer: size.packOffer ?? "",
    stock: str(size.stock),
    sku: size.sku ?? "",
    weight: str(size.weight),
    weightTouched: true,
    length: str(size.length),
    breadth: str(size.breadth),
    height: str(size.height),
    visible: !size.hidden,
  }
}

function sizeFromDraft(draft: Draft, previous?: Size): Size {
  const n = (v: string) => (v.trim() === "" ? undefined : Number(v))
  return {
    ...(previous ?? {}),
    size: previous?.size ?? "",
    unit: previous?.unit ?? "ml",
    quantity: previous?.quantity ?? 0,
    price: previous?.price ?? 0,
    packBaseIndex: draft.packBaseIndex === "" ? undefined : draft.packBaseIndex,
    packOf: draft.packOf,
    packPricing: draft.packPricing,
    packPercentOff: draft.packPricing === "percent" ? n(draft.packPercentOff) : undefined,
    discountPrice: draft.packPricing === "price" ? n(draft.finalPrice) : undefined,
    packLabel: draft.packLabel,
    packOffer: draft.packOffer,
    stock: n(draft.stock) ?? 0,
    sku: draft.sku,
    weight: n(draft.weight),
    length: n(draft.length),
    breadth: n(draft.breadth),
    height: n(draft.height),
    hidden: !draft.visible,
  }
}

/** How the preview prices a size: its own discount price when below its price. */
function simplePrice(size: Size) {
  const price = Number(size.price) || 0
  const d = Number(size.discountPrice)
  return { price, payable: d > 0 && d < price ? d : price }
}

interface ProductPacksFieldProps {
  sizes: Size[]
  onChange: (sizes: Size[]) => void
  /** The product's own weight (kg), used when a base size has none */
  productWeight?: number
  previewImage?: string
}

export function ProductPacksField({ sizes, onChange, productWeight }: ProductPacksFieldProps) {
  const singles = shopperSizesWithIndex(sizes).filter(({ size }) => Number(size.price) > 0 && size.size)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  // A new pack on the first visible single, weight prefilled as 2 x its weight
  const freshDraft = (): Draft => {
    const firstSingle = singles[0]
    const d = emptyDraft(firstSingle ? firstSingle.index : "")
    const w = firstSingle ? defaultPackWeight(d.packOf, firstSingle.size.weight ?? productWeight) : undefined
    return { ...d, weight: w === undefined ? "" : String(w) }
  }
  const [draft, setDraft] = useState<Draft>(freshDraft)
  const [error, setError] = useState("")

  const editingSaved = editingIndex !== null && !!sizes[editingIndex]?._id

  // The sizes as they would be with the pack being added or edited
  const candidate = useMemo(() => {
    if (draft.packBaseIndex === "") return null
    const next = [...sizes]
    const target = editingIndex ?? next.length
    next[target] = sizeFromDraft(draft, editingIndex !== null ? sizes[editingIndex] : undefined)
    return { sizes: next, target }
  }, [sizes, draft, editingIndex])

  const checkedCandidate = useMemo(
    () => (candidate ? { ...candidate, result: prepareSizesForSave(candidate.sizes, []) } : null),
    [candidate]
  )
  // The saved list as the server will re-price it (e.g. after a base price change)
  const checkedCurrent = useMemo(() => prepareSizesForSave(sizes, []), [sizes])

  const packs = sizes.map((size, index) => ({ size, index })).filter(({ size }) => isPackSize(size))
  const shownPacks = checkedCurrent.ok ? checkedCurrent.sizes : sizes

  const base = draft.packBaseIndex === "" ? null : sizes[draft.packBaseIndex]
  const baseWeight = base?.weight ?? productWeight
  const setDraftField = (patch: Partial<Draft>) => {
    setError("")
    setDraft((prev) => {
      const next = { ...prev, ...patch }
      if (!next.weightTouched && ("packOf" in patch || "packBaseIndex" in patch)) {
        const baseSize = next.packBaseIndex === "" ? null : sizes[next.packBaseIndex]
        const w = defaultPackWeight(next.packOf, baseSize?.weight ?? productWeight)
        next.weight = w === undefined ? "" : String(w)
      }
      return next
    })
  }

  // The edit page loads sizes after the first render, and a base size can be
  // removed or hidden: start a fresh draft on the first visible single then.
  const firstSingleIndex = singles[0]?.index ?? null
  const draftBaseIsSingle = singles.some((s) => s.index === draft.packBaseIndex)
  useEffect(() => {
    if (editingIndex === null && !draftBaseIsSingle && firstSingleIndex !== null) startNew()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstSingleIndex, draftBaseIsSingle, editingIndex])

  const startNew = () => {
    setEditingIndex(null)
    setDraft(freshDraft())
    setError("")
  }

  const savePack = () => {
    if (!checkedCandidate) {
      setError("Choose a base size.")
      return
    }
    if (!checkedCandidate.result.ok) {
      setError(checkedCandidate.result.error)
      return
    }
    const normalized = checkedCandidate.result.sizes[checkedCandidate.target] as Size
    const next = [...sizes]
    next[checkedCandidate.target] = normalized
    onChange(next)
    startNew()
  }

  const toggleHidden = (index: number) => {
    onChange(sizes.map((s, i) => (i === index ? { ...s, hidden: !s.hidden } : s)))
  }

  const remove = (index: number) => {
    const result = removeUnsavedSize(sizes, index)
    if (!result.ok) {
      setError(result.error)
      return
    }
    if (editingIndex === index) startNew()
    onChange(result.sizes)
  }

  // Preview: the cards for the base size being worked on (or the first single with packs)
  const previewBase =
    draft.packBaseIndex !== ""
      ? draft.packBaseIndex
      : (packs.find(({ size }) => !isHiddenSize(size))?.size.packBaseIndex ?? singles[0]?.index ?? null)
  const previewSizes =
    checkedCandidate?.result.ok ? (checkedCandidate.result.sizes as Size[]) : checkedCurrent.ok ? (checkedCurrent.sizes as Size[]) : sizes
  const previewOptions = previewBase === null ? [] : buildPackOptions(previewSizes, previewBase, simplePrice)
  const leftOut =
    previewBase === null
      ? []
      : previewSizes.filter(
          (s, i) =>
            isPackSize(s) &&
            !isHiddenSize(s) &&
            s.packBaseIndex === previewBase &&
            !previewOptions.some((o) => o.index === i)
        )

  const fullPrice = base ? (Number(base.price) || 0) * draft.packOf : 0
  const draftPreview = checkedCandidate?.result.ok
    ? (checkedCandidate.result.sizes[checkedCandidate.target] as Size)
    : null

  if (singles.length === 0 && packs.length === 0) {
    return (
      <p className="text-sm text-gray-500">
        Add a single size above first (with a price). Packs are built on a single size, such as 300ml.
      </p>
    )
  }

  return (
    <div className="space-y-5" data-packs-field>
      {!checkedCurrent.ok && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {checkedCurrent.error}
        </p>
      )}

      {/* Saved and added packs */}
      {packs.length > 0 && (
        <div>
          <label className={labelCls}>Packs ({packs.length})</label>
          <div className="space-y-2">
            {packs.map(({ size, index }) => {
              const shown = (shownPacks[index] as Size) ?? size
              const pct = percentOffOf(Number(shown.price) || 0, Number(shown.discountPrice) || 0)
              return (
                <div
                  key={index}
                  data-pack-row={shown.size}
                  className="flex flex-col gap-3 rounded-lg border border-gray-200 bg-white p-3 md:flex-row md:items-start md:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium text-gray-900">{shown.size}</p>
                      {shown.packLabel && (
                        <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                          {shown.packLabel}
                        </span>
                      )}
                      {size.hidden ? (
                        <span className="rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-600">Hidden</span>
                      ) : (
                        <span className="rounded-full bg-green-50 px-1.5 py-0.5 text-[10px] font-medium text-green-700">Visible</span>
                      )}
                      {!size._id && (
                        <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">Not saved yet</span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-gray-500">
                      <span>
                        ₹{shown.discountPrice} <span className="line-through">₹{shown.price}</span>
                        {pct > 0 ? ` · ${pct}% off` : ""}
                        {shown.packPricing === "percent" ? " (% off)" : " (final price)"}
                      </span>
                      <span>Stock: {shown.stock}</span>
                      {shown.sku && <span>SKU: {shown.sku}</span>}
                      {shown.weight != null && <span>{shown.weight}kg</span>}
                      {shown.packOffer && <span>Offer: {shown.packOffer}</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="flex-1 border-gray-200 md:flex-none"
                      onClick={() => {
                        setEditingIndex(index)
                        setDraft(draftOf(size))
                        setError("")
                      }}
                    >
                      <Pencil className="mr-1 h-4 w-4" />
                      Edit
                    </Button>
                    {size._id ? (
                      <Button type="button" variant="outline" className="flex-1 border-gray-200 md:flex-none" onClick={() => toggleHidden(index)}>
                        {size.hidden ? <Eye className="mr-1 h-4 w-4" /> : <EyeOff className="mr-1 h-4 w-4" />}
                        {size.hidden ? "Show" : "Hide"}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="destructive"
                        className="flex-1 bg-red-600 hover:bg-red-700 md:flex-none"
                        onClick={() => remove(index)}
                      >
                        <X className="mr-1 h-4 w-4" />
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Pack form */}
      {singles.length === 0 ? (
        <p className="text-sm text-gray-500">No single size is visible, so no pack can be added. Show a single size above first.</p>
      ) : (
      <div className="overflow-hidden rounded-xl border border-gray-200" data-pack-form>
        <div className="space-y-4 p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-emerald-700">
            {editingIndex === null ? "Add a pack" : `Edit ${sizes[editingIndex]?.size || "pack"}`}
          </p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="packBase">Base size *</label>
              <select
                id="packBase"
                value={draft.packBaseIndex}
                disabled={editingSaved}
                onChange={(e) => setDraftField({ packBaseIndex: e.target.value === "" ? "" : Number(e.target.value) })}
                className={selectCls}
              >
                {singles.map(({ size, index }) => (
                  <option key={index} value={index}>
                    {size.size} (₹{size.price})
                  </option>
                ))}
                {editingSaved && draft.packBaseIndex !== "" && !singles.some((s) => s.index === draft.packBaseIndex) && (
                  <option value={draft.packBaseIndex}>{sizes[draft.packBaseIndex]?.size} (hidden)</option>
                )}
              </select>
            </div>
            <div>
              <label className={labelCls} htmlFor="packOf">Quantity *</label>
              <select
                id="packOf"
                value={draft.packOf}
                disabled={editingSaved}
                onChange={(e) => setDraftField({ packOf: Number(e.target.value) })}
                className={selectCls}
              >
                {Array.from({ length: PACK_MAX - PACK_MIN + 1 }, (_, i) => PACK_MIN + i).map((n) => (
                  <option key={n} value={n}>
                    {base ? packName(n, base.size) : `Pack of ${n}`}
                  </option>
                ))}
              </select>
              {editingSaved && (
                <p className="mt-1 text-xs text-gray-400">A saved pack keeps its base size and quantity. Hide it and add a new one to change them.</p>
              )}
            </div>
          </div>

          <div className="space-y-3 rounded-lg bg-gray-50/60 p-3">
            <p className="text-xs text-gray-500">
              Full price: {draft.packOf} × ₹{Number(base?.price) || 0} = <strong>₹{fullPrice}</strong>
            </p>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="packPricing"
                  checked={draft.packPricing === "percent"}
                  onChange={() => setDraftField({ packPricing: "percent" })}
                  className="accent-emerald-700"
                />
                % off
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="packPricing"
                  checked={draft.packPricing === "price"}
                  onChange={() => setDraftField({ packPricing: "price" })}
                  className="accent-emerald-700"
                />
                Final price
              </label>
            </div>
            {draft.packPricing === "percent" ? (
              <div className="max-w-xs">
                <label className={labelCls} htmlFor="packPercentOff">% off *</label>
                <Input
                  id="packPercentOff"
                  type="number"
                  min={0}
                  max={PACK_PERCENT_MAX}
                  step="0.5"
                  placeholder="e.g. 15"
                  value={draft.packPercentOff}
                  onChange={(e) => setDraftField({ packPercentOff: e.target.value })}
                  className={inputCls}
                />
                <p className="mt-1 text-xs text-gray-400">Re-priced automatically if the base price changes.</p>
              </div>
            ) : (
              <div className="max-w-xs">
                <label className={labelCls} htmlFor="packFinalPrice">Final price (₹) *</label>
                <Input
                  id="packFinalPrice"
                  type="number"
                  min={1}
                  placeholder={fullPrice ? `below ${fullPrice}` : ""}
                  value={draft.finalPrice}
                  onChange={(e) => setDraftField({ finalPrice: e.target.value })}
                  className={inputCls}
                />
                <p className="mt-1 text-xs text-gray-400">Kept as it is if the base price changes, as long as it stays below the full price.</p>
              </div>
            )}
            {draftPreview && (
              <p className="text-sm text-gray-700" data-pack-price-preview>
                Customers pay <strong>₹{draftPreview.discountPrice}</strong> instead of ₹{draftPreview.price} (
                {percentOffOf(Number(draftPreview.price), Number(draftPreview.discountPrice))}% off, save ₹
                {Number(draftPreview.price) - Number(draftPreview.discountPrice)}).
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="packLabel">Label</label>
              <Input
                id="packLabel"
                maxLength={PACK_LABEL_MAX}
                placeholder="e.g. Best value"
                value={draft.packLabel}
                onChange={(e) => setDraftField({ packLabel: e.target.value })}
                className={inputCls}
              />
              <p className="mt-1 text-xs text-gray-400">
                {draft.packLabel.length}/{PACK_LABEL_MAX} characters. Shown on top of the card.
              </p>
            </div>
            <div>
              <label className={labelCls} htmlFor="packOffer">Offer text</label>
              <Input
                id="packOffer"
                maxLength={PACK_OFFER_MAX}
                placeholder="optional"
                value={draft.packOffer}
                onChange={(e) => setDraftField({ packOffer: e.target.value })}
                className={inputCls}
                aria-describedby="packOfferWarning"
              />
              <p className="mt-1 text-xs text-gray-400">
                {draft.packOffer.length}/{PACK_OFFER_MAX} characters.
              </p>
              <p id="packOfferWarning" className="mt-1 text-xs font-medium text-amber-700">
                {PACK_OFFER_WARNING}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="packStock">Stock *</label>
              <Input
                id="packStock"
                type="number"
                min={0}
                placeholder="0"
                value={draft.stock}
                onChange={(e) => setDraftField({ stock: e.target.value })}
                className={inputCls}
              />
              <p className="mt-1 text-xs text-gray-400">The pack's own stock. It doesn't change the single size's stock.</p>
            </div>
            <div>
              <label className={labelCls} htmlFor="packSku">SKU *</label>
              <Input
                id="packSku"
                placeholder="e.g. NZ-FW-300-P2"
                value={draft.sku}
                onChange={(e) => setDraftField({ sku: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <p className={labelCls}>Shipping (the packed box)</p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs text-gray-400" htmlFor="packWeight">Weight (kg) *</label>
                <Input
                  id="packWeight"
                  type="number"
                  step="0.01"
                  value={draft.weight}
                  onChange={(e) => setDraftField({ weight: e.target.value, weightTouched: true })}
                  className={`${inputCls} text-sm`}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-gray-400" htmlFor="packLength">Length (cm)</label>
                <Input id="packLength" type="number" step="0.1" value={draft.length} onChange={(e) => setDraftField({ length: e.target.value })} className={`${inputCls} text-sm`} />
              </div>
              <div>
                <label className="mb-1 block text-xs text-gray-400" htmlFor="packBreadth">Breadth (cm)</label>
                <Input id="packBreadth" type="number" step="0.1" value={draft.breadth} onChange={(e) => setDraftField({ breadth: e.target.value })} className={`${inputCls} text-sm`} />
              </div>
              <div>
                <label className="mb-1 block text-xs text-gray-400" htmlFor="packHeight">Height (cm)</label>
                <Input id="packHeight" type="number" step="0.1" value={draft.height} onChange={(e) => setDraftField({ height: e.target.value })} className={`${inputCls} text-sm`} />
              </div>
            </div>
            <p className="mt-1 text-xs text-gray-400">
              Weight is prefilled as {draft.packOf} × {baseWeight ? `${baseWeight}kg` : "the single's weight"}; change it to the weighed box.
              Box size left empty uses the product's box size.
            </p>
          </div>

          <label className="flex items-center gap-2 text-sm text-gray-900">
            <input
              type="checkbox"
              checked={draft.visible}
              onChange={(e) => setDraftField({ visible: e.target.checked })}
              className="h-4 w-4 accent-emerald-700"
            />
            Visible on the product page
          </label>

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert" data-pack-error>
              {error}
            </p>
          )}
        </div>
        <div className="grid grid-cols-1 gap-4 border-t border-gray-100 bg-white p-4 md:grid-cols-2">
          <Button type="button" onClick={savePack} variant="outline" className="w-full border-gray-200">
            {editingIndex === null ? "Add pack" : "Update pack"}
          </Button>
          {editingIndex !== null && (
            <Button type="button" onClick={startNew} variant="secondary" className="w-full">
              Cancel
            </Button>
          )}
        </div>
      </div>
      )}

      {/* Live preview */}
      {previewOptions.length > 0 && (
        <div data-pack-preview>
          <p className={labelCls}>Preview on the product page{previewBase !== null ? ` (${sizes[previewBase]?.size})` : ""}</p>
          <div className="max-w-md rounded-xl border border-dashed border-gray-200 p-3">
            {previewOptions.length > 1 ? (
              <PackCards options={previewOptions} selectedIndex={previewOptions[1]?.index ?? null} />
            ) : (
              <p className="text-sm text-gray-500">No visible packs for this size, so the product page shows no pack cards.</p>
            )}
          </div>
          {leftOut.length > 0 && (
            <p className="mt-2 text-xs text-amber-700">
              Not shown: {leftOut.map((s) => s.size).join(", ")}. A pack only shows when it costs less than buying that many singles.
            </p>
          )}
          <p className="mt-1 text-xs text-gray-400">
            Uses the size prices above. On the site, a running sale on the single size can make a pack cost the same as singles; the pack is then not shown.
          </p>
        </div>
      )}
    </div>
  )
}
