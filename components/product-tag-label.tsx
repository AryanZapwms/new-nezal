// components/product-tag-label.tsx
//
// The flat product tag shown in a corner of a product image: top-left on
// product cards, top-right on the product page and in the admin preview.
// Labels, colours and the Automatic rule live in lib/product-tags.ts.
import { Crown, Gem, Heart, HeartHandshake, ShieldCheck, Sparkles, Star, ThumbsUp, TrendingUp } from "lucide-react"
import type { ResolvedTag, TagIcon } from "@/lib/product-tags"

const ICONS: Record<TagIcon, typeof Crown> = {
  crown: Crown,
  heart: Heart,
  "heart-handshake": HeartHandshake,
  shield: ShieldCheck,
  star: Star,
  "thumbs-up": ThumbsUp,
  sparkles: Sparkles,
  trending: TrendingUp,
  gem: Gem,
}

interface ProductTagLabelProps {
  tag: ResolvedTag | null
  /** "card": compact, for product cards (fits "Customer Favourite" on a
   *  2-column phone card). "page": the product page and admin preview. */
  size?: "card" | "page"
  /** Positioning classes from the caller, e.g. "absolute right-2 top-2 z-20" */
  className?: string
  /** Wrap onto more lines instead of cutting the label short (product
   *  cards, where the tag shares the top edge with the heart or discount). */
  wrap?: boolean
}

export function ProductTagLabel({ tag, size = "card", className = "", wrap = false }: ProductTagLabelProps) {
  if (!tag) return null
  const Icon = ICONS[tag.style.icon]
  // Card size stays compact at every width: the narrowest cards (4 columns
  // beside the category sidebar at 768px) are about 160px wide.
  const sizing =
    size === "page"
      ? "gap-1.5 rounded-lg px-2.5 py-1.5 text-xs tracking-wide"
      : "gap-1 rounded-md px-1.5 py-0.5 text-[10px] sm:py-1"
  const iconSize = size === "page" ? "h-3.5 w-3.5" : "h-3 w-3"
  return (
    <span
      data-product-tag={tag.label}
      className={`pointer-events-none inline-flex max-w-full items-center font-bold shadow-md ${wrap ? "leading-tight" : "whitespace-nowrap leading-none"} ${sizing} ${className}`}
      style={{ backgroundColor: tag.style.bg, color: tag.style.fg }}
    >
      <Icon className={`${iconSize} flex-shrink-0`} aria-hidden="true" />
      <span className={wrap ? "line-clamp-3 break-words" : "truncate"}>{tag.label}</span>
    </span>
  )
}
