// components/admin/product-banner-field.tsx
//
// "Banner" section of the add and edit product forms. The server checks
// everything again (parseBannerInput in lib/product-banner.ts).
"use client"

import { ImageUploadField } from "@/components/admin/image-upload-field"
import { Input } from "@/components/ui/input"
import {
  BANNER_ALT_MAX,
  BANNER_DESKTOP_SIZE,
  BANNER_MOBILE_SIZE,
  type ProductBannerData,
} from "@/lib/product-banner"

export type BannerFormValue = Required<ProductBannerData>

export const EMPTY_BANNER: BannerFormValue = { enabled: false, image: "", mobileImage: "", alt: "", link: "" }

export function bannerFormValueOf(banner: ProductBannerData | null | undefined): BannerFormValue {
  return {
    enabled: banner?.enabled === true,
    image: banner?.image ?? "",
    mobileImage: banner?.mobileImage ?? "",
    alt: banner?.alt ?? "",
    link: banner?.link ?? "",
  }
}

function Preview({ label, src, shape }: { label: string; src: string; shape: string }) {
  return (
    <div>
      <p className="mb-1.5 text-xs text-gray-500">{label}</p>
      <div className={`w-full overflow-hidden rounded-xl border border-gray-200 bg-gray-50 ${shape}`}>
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-gray-400">No image yet</div>
        )}
      </div>
    </div>
  )
}

export function ProductBannerField({ value, onChange }: { value: BannerFormValue; onChange: (v: BannerFormValue) => void }) {
  const set = (patch: Partial<BannerFormValue>) => onChange({ ...value, ...patch })

  return (
    <div className="space-y-5" data-banner-field>
      <label className="flex items-center gap-2.5 text-sm font-medium text-gray-800">
        <input
          id="bannerEnabled"
          type="checkbox"
          checked={value.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
          className="h-4 w-4 accent-emerald-700"
        />
        Show this banner on the product page
      </label>

      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <ImageUploadField
            id="bannerImage"
            label="Desktop image"
            folder="products"
            value={value.image}
            onChange={(image) => set({ image })}
            hidePreview
          />
          <p className="mt-1.5 text-xs text-gray-500">Recommended size: {BANNER_DESKTOP_SIZE}. Up to 5MB.</p>
        </div>
        <div>
          <ImageUploadField
            id="bannerMobileImage"
            label="Mobile image (optional)"
            folder="products"
            value={value.mobileImage}
            onChange={(mobileImage) => set({ mobileImage })}
            hidePreview
          />
          <p className="mt-1.5 text-xs text-gray-500">
            Recommended size: {BANNER_MOBILE_SIZE}. If empty, phones show the desktop image.
          </p>
        </div>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor="bannerAlt" className="text-sm font-medium text-gray-900">Image description</label>
          <Input
            id="bannerAlt"
            type="text"
            value={value.alt}
            maxLength={BANNER_ALT_MAX}
            onChange={(e) => set({ alt: e.target.value })}
            placeholder="e.g. Buy two face washes and save 15%"
            className="bg-white"
          />
          <p className="text-xs text-gray-500">Read aloud to people who can&apos;t see the image. Include any words shown in it.</p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="bannerLink" className="text-sm font-medium text-gray-900">Link (optional)</label>
          <Input
            id="bannerLink"
            type="text"
            value={value.link}
            onChange={(e) => set({ link: e.target.value })}
            placeholder="/shop or https://…"
            className="bg-white"
          />
          <p className="text-xs text-gray-500">A page on this site, starting with /, or an https:// address.</p>
        </div>
      </div>

      <div className="grid items-start gap-5 md:grid-cols-[2fr_1fr]">
        <Preview label="Preview: desktop" src={value.image} shape="aspect-[3/1]" />
        <Preview
          label="Preview: mobile"
          src={value.mobileImage || value.image}
          shape={value.mobileImage ? "aspect-[2/1]" : "aspect-[3/1]"}
        />
      </div>
    </div>
  )
}
