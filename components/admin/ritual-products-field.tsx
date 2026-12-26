// components/admin/ritual-products-field.tsx
//
// The products picked for a ritual, in the add and edit ritual forms. For each
// product the admin can choose its size or pack and an image for this ritual's
// card. The server checks everything again (lib/ritual-products.ts).
"use client"

import { useState } from "react"
import Image from "next/image"
import { AlertTriangle, ChevronDown, ChevronUp, X } from "lucide-react"
import { ImageUploadField } from "@/components/admin/image-upload-field"
import { resolveCurrentPrice } from "@/lib/pricing"
import { isHiddenSize } from "@/lib/product-packs"
import { sizeLabel } from "@/lib/size-label"

export interface RitualProductSize {
  size: string
  unit?: string
  price: number
  discountPrice?: number | null
  stock?: number
  hidden?: boolean
  packOf?: number | null
}

export interface RitualFormProduct {
  _id: string
  name: string
  image: string
  price: number
  discountPrice?: number | null
  salePercentage?: number | null
  sizes: RitualProductSize[]
  /** Position in sizes; null = the shopper picks, as before */
  sizeIndex: number | null
  /** Used only on this ritual's card; "" = the normal product image */
  ritualImage: string
}

/** Form value for a product from the search or a saved ritual */
export function ritualFormProduct(p: any, option?: { sizeIndex?: number | null; image?: string } | null): RitualFormProduct {
  return {
    _id: p._id, name: p.name, image: p.image, price: p.price,
    discountPrice: p.discountPrice, salePercentage: p.salePercentage,
    sizes: p.sizes ?? [],
    sizeIndex: option?.sizeIndex ?? null,
    ritualImage: option?.image ?? "",
  }
}

/** The request field for a save */
export function ritualOptionFields(products: RitualFormProduct[]) {
  return products.map((p) => ({ product: p._id, sizeIndex: p.sizeIndex, image: p.ritualImage.trim() }))
}

function warningFor(p: RitualFormProduct): string | null {
  if (p.sizeIndex === null) return null
  const size = p.sizes[p.sizeIndex]
  if (!size) return "The chosen size no longer exists. Choose another, or customers will see this product as unavailable."
  if (isHiddenSize(size)) return `“${sizeLabel(size)}” is hidden. Customers will see this product as unavailable in the ritual.`
  if (!((size.stock ?? 0) > 0)) return `“${sizeLabel(size)}” is out of stock. Customers will see this product as unavailable in the ritual.`
  return null
}

const NO_FLASH_SALES = new Map()

function optionText(p: RitualFormProduct, size: RitualProductSize): string {
  const { price, discountPrice } = resolveCurrentPrice(p, NO_FLASH_SALES, size)
  const state = isHiddenSize(size) ? "hidden" : (size.stock ?? 0) > 0 ? `${size.stock} in stock` : "out of stock"
  return `${sizeLabel(size)}: ₹${discountPrice ?? price}, ${state}`
}

function ProductRow({ product: p, onChange, onRemove }: {
  product: RitualFormProduct
  onChange: (p: RitualFormProduct) => void
  onRemove: () => void
}) {
  const [imageOpen, setImageOpen] = useState(!!p.ritualImage)
  const warning = warningFor(p)
  const missing = p.sizeIndex !== null && !p.sizes[p.sizeIndex]
  const thumb = p.ritualImage || p.image

  return (
    <div className="space-y-3 rounded-lg border border-gray-200 bg-white px-3 py-3" data-ritual-product={p._id}>
      <div className="flex items-center gap-3">
        <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-gray-200 bg-gray-100">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {p.ritualImage ? <img src={thumb} alt="" className="h-full w-full object-cover" /> : thumb && <Image src={thumb} alt="" fill sizes="40px" className="object-cover" />}
        </div>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-900">{p.name}</span>
        <button type="button" onClick={onRemove} aria-label={`Remove ${p.name}`} className="shrink-0 text-gray-400 hover:text-red-600">
          <X className="h-4 w-4" />
        </button>
      </div>

      {p.sizes.length > 0 && (
        <div>
          <label htmlFor={`ritual-size-${p._id}`} className="mb-1 block text-xs font-medium text-gray-600">Size or pack</label>
          <select
            id={`ritual-size-${p._id}`}
            value={p.sizeIndex ?? ""}
            onChange={(e) => onChange({ ...p, sizeIndex: e.target.value === "" ? null : Number(e.target.value) })}
            className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="">Not chosen: customers pick a size</option>
            {p.sizes.map((size, i) => <option key={i} value={i}>{optionText(p, size)}</option>)}
            {missing && <option value={p.sizeIndex!}>Size no longer exists</option>}
          </select>
          {warning && (
            <p role="alert" className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" /> {warning}
            </p>
          )}
        </div>
      )}

      <div>
        <button
          type="button"
          onClick={() => setImageOpen((v) => !v)}
          aria-expanded={imageOpen}
          className="flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
        >
          {imageOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          Image for this ritual {p.ritualImage ? "(set)" : "(optional)"}
        </button>
        {imageOpen && (
          <div className="mt-2 space-y-2">
            <ImageUploadField
              id={`ritual-image-${p._id}`}
              label="Ritual card image"
              folder="products"
              value={p.ritualImage}
              onChange={(ritualImage) => onChange({ ...p, ritualImage })}
              hidePreview
            />
            <p className="text-xs text-gray-500">
              Recommended size: 800 × 600 px. Shown only on this ritual&apos;s card. If empty, the normal product image is used.
            </p>
            {p.ritualImage && (
              <div className="aspect-[4/3] w-40 overflow-hidden rounded-lg border border-gray-200 bg-gray-50">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.ritualImage} alt="Preview of the ritual card image" className="h-full w-full object-cover" />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function RitualProductsField({ products, onChange }: {
  products: RitualFormProduct[]
  onChange: (products: RitualFormProduct[]) => void
}) {
  if (products.length === 0) return null
  return (
    <div className="mt-3 space-y-2 border-t border-gray-200 pt-3">
      {products.map((p) => (
        <ProductRow
          key={p._id}
          product={p}
          onChange={(next) => onChange(products.map((x) => (x._id === p._id ? next : x)))}
          onRemove={() => onChange(products.filter((x) => x._id !== p._id))}
        />
      ))}
    </div>
  )
}
