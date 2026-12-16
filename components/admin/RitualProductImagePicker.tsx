"use client"
// components/admin/RitualProductImagePicker.tsx
//
// Used in the admin Add / Edit Ritual pages. Shows the image a product will
// use on the ritual page (the product's default image unless the admin picks
// another) and lets the admin choose any one of that product's images.

import Image from "next/image"
import { Check, ImageIcon, Pencil, RotateCcw } from "lucide-react"

/** All unique images of a product, default image first. */
export function productImageList(p: { image?: string; images?: string[] }): string[] {
  const list = [p.image, ...(p.images || [])].filter(
    (u): u is string => typeof u === "string" && u.trim() !== ""
  )
  return Array.from(new Set(list))
}

interface ThumbProps {
  /** Image currently shown for this product on the ritual */
  src: string
  alt: string
  /** true when the admin picked a non-default image */
  isCustom: boolean
  /** number of images available to choose from */
  count: number
  open: boolean
  onToggle: () => void
}

/** Small clickable thumbnail shown at the start of a product row. */
export function RitualImageThumb({ src, alt, isCustom, count, open, onToggle }: ThumbProps) {
  const canEdit = count > 1
  return (
    <button
      type="button"
      onClick={canEdit ? onToggle : undefined}
      disabled={!canEdit}
      title={canEdit ? "Change image for this ritual" : "This product has only one image"}
      className={`group relative h-10 w-10 shrink-0 rounded-lg overflow-hidden bg-gray-100 border transition-colors ${
        open ? "border-emerald-700 ring-2 ring-emerald-700/20" : isCustom ? "border-emerald-600" : "border-gray-200"
      } ${canEdit ? "cursor-pointer" : "cursor-default"}`}
    >
      {src ? (
        <Image src={src} alt={alt} fill sizes="40px" className="object-cover" />
      ) : (
        <ImageIcon className="w-4 h-4 text-gray-300 m-auto" />
      )}
      {canEdit && (
        <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity">
          <Pencil className="w-3.5 h-3.5 text-white" />
        </span>
      )}
    </button>
  )
}

interface PanelProps {
  productName: string
  images: string[]
  /** "" = default image */
  selected: string
  onSelect: (url: string) => void
  onClose: () => void
}

/** Expanded grid of every image of the product; click one to select it. */
export function RitualImagePanel({ productName, images, selected, onSelect, onClose }: PanelProps) {
  const defaultImage = images[0] || ""
  const current = selected || defaultImage

  return (
    <div className="mt-2 rounded-lg border border-gray-200 bg-gray-50 p-3">
      <div className="flex items-center justify-between mb-2 gap-2">
        <p className="text-xs text-gray-500">
          Choose the image shown for <span className="font-medium text-gray-700">{productName}</span> in this ritual
        </p>
        <div className="flex items-center gap-1 shrink-0">
          {selected && selected !== defaultImage && (
            <button
              type="button"
              onClick={() => onSelect("")}
              className="flex items-center gap-1 text-xs text-gray-500 hover:text-gray-900 px-2 py-1 rounded-md hover:bg-white"
            >
              <RotateCcw className="w-3 h-3" /> Use default
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-medium text-emerald-700 hover:text-emerald-800 px-2 py-1 rounded-md hover:bg-white"
          >
            Done
          </button>
        </div>
      </div>

      <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
        {images.map((url, i) => {
          const active = url === current
          return (
            <button
              key={url}
              type="button"
              onClick={() => onSelect(i === 0 ? "" : url)}
              aria-pressed={active}
              title={i === 0 ? "Default product image" : `Image ${i + 1}`}
              className={`relative aspect-square rounded-lg overflow-hidden bg-white border-2 transition-all ${
                active ? "border-emerald-700 ring-2 ring-emerald-700/20" : "border-transparent hover:border-gray-300"
              }`}
            >
              <Image src={url} alt={`${productName} image ${i + 1}`} fill sizes="96px" className="object-cover" />
              {i === 0 && (
                <span className="absolute bottom-1 left-1 bg-black/60 text-white text-[9px] px-1.5 py-0.5 rounded">
                  Default
                </span>
              )}
              {active && (
                <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-emerald-700 flex items-center justify-center">
                  <Check className="w-3 h-3 text-white" />
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
