// components/admin/product-tag-field.tsx
//
// "Product tag" control for the add and edit product forms: the dropdown,
// the custom text + style for "Custom", and a live preview drawn with the
// same component the shop uses. The server validates again
// (parseTagInput in lib/product-tags.ts).
"use client"

import { ProductTagLabel } from "@/components/product-tag-label"
import {
  CUSTOM_TAG_MAX_LENGTH,
  PRESET_TAG_IDS,
  TAG_CHOICES,
  TAG_STYLES,
  isPresetTag,
  resolveProductTag,
  tagChoiceOf,
  type PresetTagId,
  type ProductTagFields,
  type TagChoice,
} from "@/lib/product-tags"

export interface TagFormValue {
  choice: TagChoice
  text: string
  style: PresetTagId
}

export const EMPTY_TAG_VALUE: TagFormValue = { choice: "auto", text: "", style: "bestseller" }

/** Form value for a product loaded from the API */
export function tagFormValueOf(p: ProductTagFields | null | undefined): TagFormValue {
  return {
    choice: tagChoiceOf(p),
    text: typeof p?.productTagText === "string" ? p.productTagText : "",
    style: isPresetTag(p?.productTagStyle) ? p!.productTagStyle as PresetTagId : "bestseller",
  }
}

/** The request fields for a save (always sent, so the server saves exactly what the form shows) */
export function tagRequestFields(v: TagFormValue) {
  return v.choice === "custom"
    ? { productTag: "custom", productTagText: v.text.trim(), productTagStyle: v.style }
    : { productTag: v.choice }
}

/** A message to show before submitting, or null when the value is fine */
export function tagFormError(v: TagFormValue): string | null {
  if (v.choice !== "custom") return null
  const text = v.text.trim()
  if (!text) return "Enter the custom tag text."
  if (text.length > CUSTOM_TAG_MAX_LENGTH) return `Custom tag text can be at most ${CUSTOM_TAG_MAX_LENGTH} characters.`
  return null
}

interface ProductTagFieldProps {
  value: TagFormValue
  onChange: (v: TagFormValue) => void
  /** The form's "Best Seller" box — what Automatic follows */
  isBestSeller: boolean
  /** First product image, for the preview */
  previewImage?: string
}

const selectClass =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-emerald-600 focus:outline-none focus:ring-1 focus:ring-emerald-600"

export function ProductTagField({ value, onChange, isBestSeller, previewImage }: ProductTagFieldProps) {
  const preview = resolveProductTag(
    value.choice === "auto"
      ? { isBestSeller }
      : { productTag: value.choice, productTagText: value.text, productTagStyle: value.style },
  )
  const error = tagFormError(value)

  return (
    <div className="grid gap-5 sm:grid-cols-[1fr_auto]">
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="productTag" className="text-sm font-medium text-gray-900">
            Product tag
          </label>
          <select
            id="productTag"
            value={value.choice}
            onChange={(e) => onChange({ ...value, choice: e.target.value as TagChoice })}
            className={selectClass}
          >
            {TAG_CHOICES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
          {value.choice === "auto" && (
            <p className="text-xs text-gray-500">
              Shows “Bestseller” while the Best Seller box below is ticked, and nothing otherwise.
            </p>
          )}
        </div>

        {value.choice === "custom" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="productTagText" className="text-sm font-medium text-gray-900">
                Custom text
              </label>
              <input
                id="productTagText"
                type="text"
                value={value.text}
                maxLength={CUSTOM_TAG_MAX_LENGTH}
                onChange={(e) => onChange({ ...value, text: e.target.value })}
                placeholder="e.g. Monsoon Special"
                className={selectClass}
                aria-describedby="productTagTextHelp"
              />
              <p id="productTagTextHelp" className={`text-xs ${error ? "text-red-600" : "text-gray-500"}`}>
                {error ?? `${value.text.trim().length}/${CUSTOM_TAG_MAX_LENGTH} characters`}
              </p>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="productTagStyle" className="text-sm font-medium text-gray-900">
                Style
              </label>
              <select
                id="productTagStyle"
                value={value.style}
                onChange={(e) => onChange({ ...value, style: e.target.value as PresetTagId })}
                className={selectClass}
              >
                {PRESET_TAG_IDS.map((id) => (
                  <option key={id} value={id}>
                    Like “{TAG_STYLES[id].label}”
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Live preview — same component and size as the product page */}
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-gray-900">Preview</p>
        <div
          className="relative h-44 w-44 overflow-hidden rounded-xl border border-gray-200 bg-white"
          aria-label={preview ? `Preview: ${preview.label}` : "Preview: no tag"}
        >
          {previewImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={previewImage} alt="" className="h-full w-full object-contain" />
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-gray-400">No image yet</div>
          )}
          <ProductTagLabel tag={preview} size="page" className="absolute right-2 top-2 max-w-[calc(100%-1rem)]" />
          {!preview && (
            <span className="absolute inset-x-0 bottom-2 text-center text-xs text-gray-500">No tag shown</span>
          )}
        </div>
      </div>
    </div>
  )
}
