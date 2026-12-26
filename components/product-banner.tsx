// components/product-banner.tsx
//
// A product's banner on its page (lib/product-banner.ts). Renders nothing when
// it's off, has no image, or the image fails to load. The box has a fixed
// shape, so the page doesn't jump while the image loads.
"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { visibleBanner, type ProductBannerData } from "@/lib/product-banner"

export function ProductBanner({ banner }: { banner?: ProductBannerData | null }) {
  const shown = visibleBanner(banner)
  const imgRef = useRef<HTMLImageElement>(null)
  const [failed, setFailed] = useState(false)

  // The image can fail before React attaches onError
  useEffect(() => {
    const img = imgRef.current
    if (img?.complete && img.naturalWidth === 0) setFailed(true)
  }, [])

  if (!shown || failed) return null

  const boxClass = `block w-full overflow-hidden rounded-2xl ${shown.mobileImage ? "aspect-[2/1] md:aspect-[3/1]" : "aspect-[3/1]"}`
  const image = (
    <picture>
      {shown.mobileImage && <source media="(max-width: 767px)" srcSet={shown.mobileImage} />}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={imgRef} src={shown.image} alt={shown.alt ?? ""} className="h-full w-full object-cover" onError={() => setFailed(true)} />
    </picture>
  )

  if (!shown.link) return <div className={boxClass} data-product-banner>{image}</div>
  if (shown.link.startsWith("/")) return <Link href={shown.link} className={boxClass} data-product-banner>{image}</Link>
  return (
    <a href={shown.link} target="_blank" rel="noopener noreferrer" className={boxClass} data-product-banner>
      {image}
    </a>
  )
}
