// app/shop/[company]/product/[id]/product-detail-client.tsx
//
// The product page's UI. page.tsx loads the product and its reviews on the
// server and passes them in, so the first HTML already shows the product.
// Only "You May Also Like" (below the fold) is still fetched in the browser.

"use client"

import { FormEvent, MouseEvent, useCallback, useEffect, useRef, useState, useMemo, memo } from "react"
import Image from "next/image"
import { useSession } from "next-auth/react"
import { Star, ShoppingCart, Zap, Heart, Truck, RotateCcw, Leaf, Tag, ChevronLeft, ChevronRight, BadgeCheck, Clock, Package, Loader2 } from "lucide-react"
import { useCartStore, trackAddToCartEvents, type CartItem } from "@/lib/store/cart-store"
import { useBuyNowStore } from "@/lib/store/buy-now-store"
import ProductCard from "@/components/product-card"
import FAQ from "@/components/FAQ"
import { fetchWithCache } from "@/lib/cacheClient"
import { trackViewContent, whenPixelReady } from "@/lib/facebook-pixel"
import { engageProduct, engageTrack, firstNameOf, type EngageProductDetails } from "@/lib/engage360"
import { useToast } from "@/hooks/use-toast"
import { useRouter } from "next/navigation"
import ProductDescription from "@/components/ProductDescription"
import ProductSections from "@/components/ProductSections"
import { WishlistButton } from "@/components/wishlist-button"
import { ProductTagLabel } from "@/components/product-tag-label"
import { sizeLabel } from "@/lib/size-label"
import { resolveProductTag } from "@/lib/product-tags"
import { useShiprocketCheckout } from "@/hooks/use-shiprocket-checkout"
import { PackCards } from "@/components/pack-cards"
import { ProductBanner } from "@/components/product-banner"
import { buildPackOptions, isPackSize, percentOffOf, shopperSizesWithIndex, type PackOption } from "@/lib/product-packs"
import type { ProductDetail as Product, ProductSize as Size } from "@/lib/product-detail"



// ── Cache config ──────────────────────────────────────────
const TTL = 1000 * 60 * 2          // 2 min in-memory TTL
const MAX_AGE = 1000 * 60 * 10     // 10 min max localStorage age (was 24h)

function suggestedProductsCacheKey(companySlug: string, productId: string, categorySlug?: string) {
  return `suggested:products:${companySlug}:${categorySlug || "none"}:${productId}`
}

// ── Countdown helper ───────────────────────────────────────
function getTimeRemaining(endsAt: string) {
  const total = new Date(endsAt).getTime() - Date.now()
  if (total <= 0) return null
  const hours = Math.floor(total / (1000 * 60 * 60))
  const minutes = Math.floor((total % (1000 * 60 * 60)) / (1000 * 60))
  const seconds = Math.floor((total % (1000 * 60)) / 1000)
  return { hours, minutes, seconds, total }
}

function getFlashPrice(basePrice: number, flashSale?: Product["flashSale"] | null) {
  if (!flashSale) return undefined
  return Math.round(basePrice - (basePrice * flashSale.discountPercent) / 100)
}

// ── Amazon affiliate link helper ───────────────────────────
// Set NEXT_PUBLIC_AMAZON_AFFILIATE_TAG in your env once you have an
// Amazon Associates tag (e.g. "nezal-21"). Until then, the raw URL is used as-is.
function buildAmazonLink(rawUrl: string): string {
  const tag = process.env.NEXT_PUBLIC_AMAZON_AFFILIATE_TAG
  if (!tag) return rawUrl
  try {
    const url = new URL(rawUrl)
    url.searchParams.set("tag", tag)
    return url.toString()
  } catch {
    return rawUrl // malformed URL saved in admin — fall back to as-is rather than break the button
  }
}

// ── API helpers ───────────────────────────────────────────
async function fetchSuggestedProductsAPI(
  companySlug: string,
  productId: string,
  categorySlug?: string
): Promise<SuggestedProduct[]> {
  const TARGET = 6
  const excludeIds = [productId]
  let results: SuggestedProduct[] = []

  // 1) Prefer products from the SAME CATEGORY (most relevant)
  if (categorySlug) {
    const catParams = new URLSearchParams({
      category: categorySlug,
      limit: String(TARGET),
      exclude: excludeIds.join(","),
    })
    const catRes = await fetch(`/api/products?${catParams}`, { cache: "no-store" })
    if (catRes.ok) {
      const catData = await catRes.json()
      results = catData.products || []
      excludeIds.push(...results.map((p: SuggestedProduct) => p._id))
    }
  }

  // 2) Fill any remaining slots with same-company products
  if (results.length < TARGET) {
    const remaining = TARGET - results.length
    const companyParams = new URLSearchParams({
      company: companySlug,
      limit: String(remaining),
      exclude: excludeIds.join(","),
    })
    const companyRes = await fetch(`/api/products?${companyParams}`, { cache: "no-store" })
    if (companyRes.ok) {
      const companyData = await companyRes.json()
      results = [...results, ...(companyData.products || [])]
    }
  }

  return results
}

// ── Types ─────────────────────────────────────────────────
// Product and Size come from lib/product-detail.ts (the shape page.tsx passes in)
interface SuggestedProduct {
  _id: string
  name: string
  price: number
  discountPrice?: number
  salePercentage?: number | null
  image: string
  company: { name: string; slug: string }
  isBestSeller?: boolean
  productTag?: string
  productTagText?: string
  productTagStyle?: string
  stock?: number
  sizes?: Size[]
  flashSale?: {
    saleId: string
    saleName: string
    discountPercent: number
    endsAt: string
  } | null
}

type RatingKey = 1 | 2 | 3 | 4 | 5

interface ReviewSummary {
  total: number
  averageRating: number
  ratingCounts: Record<RatingKey, number>
}

interface ProductReview {
  id: string
  productId: string
  userId: string
  rating: number
  comment: string
  userName: string
  reply: { message: string; repliedAt: string; repliedBy: string; repliedByName: string } | null
  createdAt: string
  updatedAt: string
}

const defaultReviewSummary: ReviewSummary = {
  total: 0,
  averageRating: 0,
  ratingCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
}

function parseReviewSummary(summary: any): ReviewSummary {
  if (!summary) return { ...defaultReviewSummary, ratingCounts: { ...defaultReviewSummary.ratingCounts } }
  return {
    total: typeof summary.total === "number" ? summary.total : 0,
    averageRating: typeof summary.averageRating === "number" ? summary.averageRating : 0,
    ratingCounts: {
      1: summary.ratingCounts?.[1] ?? 0,
      2: summary.ratingCounts?.[2] ?? 0,
      3: summary.ratingCounts?.[3] ?? 0,
      4: summary.ratingCounts?.[4] ?? 0,
      5: summary.ratingCounts?.[5] ?? 0,
    },
  }
}

function parseProductReview(review: any): ProductReview {
  const resolveId = (value: any) => {
    if (typeof value === "string") return value
    if (value?._id) return value._id.toString()
    if (typeof value?.toString === "function") return value.toString()
    return ""
  }
  const reply = review?.reply
    ? {
        message: typeof review.reply.message === "string" ? review.reply.message : "",
        repliedAt:
          typeof review.reply.repliedAt === "string"
            ? review.reply.repliedAt
            : review.reply.repliedAt instanceof Date
              ? review.reply.repliedAt.toISOString()
              : "",
        repliedBy: resolveId(review.reply.repliedBy),
        repliedByName: typeof review.reply.repliedByName === "string" ? review.reply.repliedByName : "",
      }
    : null
  return {
    id: resolveId(review?.id ?? review?._id),
    productId: resolveId(review?.productId ?? review?.product),
    userId: resolveId(review?.userId ?? review?.user),
    rating: Number(review?.rating) || 0,
    comment: typeof review?.comment === "string" ? review.comment : "",
    userName: typeof review?.userName === "string" ? review.userName : "",
    reply: reply && reply.message ? reply : null,
    createdAt:
      typeof review?.createdAt === "string"
        ? review.createdAt
        : review?.createdAt instanceof Date
          ? review.createdAt.toISOString()
          : "",
    updatedAt:
      typeof review?.updatedAt === "string"
        ? review.updatedAt
        : review?.updatedAt instanceof Date
          ? review.updatedAt.toISOString()
          : "",
  }
}

// ── Pricing ───────────────────────────────────────────────
// The size the page opens on: the first single size in stock. When every
// single is sold out, the first in-stock pack shown for one (none otherwise).
// Packs and hidden sizes are never picked here (lib/product-packs.ts).
function getDefaultSize(product: Product): Size | null {
  const singles = shopperSizesWithIndex(product.sizes)
  const inStock = singles.find(({ size }) => size.stock > 0)
  if (inStock) return inStock.size
  for (const { index } of singles) {
    const pack = getPackOptions(product, index).find((o) => o.packOf > 1 && !o.outOfStock)
    if (pack) return pack.size
  }
  return null
}

// The pack cards for the single size at baseIndex ("Pack of 1", then its
// visible packs that cost less than buying singles), priced as on screen.
function getPackOptions(product: Product, baseIndex: number): PackOption<Size>[] {
  return buildPackOptions(product.sizes, baseIndex, (s) => {
    const { currentPrice, currentDiscountPrice } = getSizePricing(product, s)
    return { price: currentPrice, payable: currentDiscountPrice || currentPrice }
  })
}

// Full and discounted price for a size, or for the product itself when no
// size is selected. The rendered price and the ViewContent event both come
// from here, so the value sent to Meta is the price on screen.
function getSizePricing(product: Product, size: Size | null) {
  const currentPrice = size ? size.price : product.price
  // product.discountPrice already reflects whichever sale (flash, direct,
  // or collection — see lib/sale.ts) is currently in effect on the base
  // price. Sizes carry their own legacy per-size discountPrice
  // independently, so a product-level sale would otherwise never show up
  // once a size is selected — derive the sale's percentage-off here and
  // apply it to the selected size's own price instead.
  const basePrice = product.price ?? 0
  const percentOff =
    product.salePercentage != null && product.salePercentage > 0
      ? product.salePercentage / 100
      : product.discountPrice != null && product.discountPrice < basePrice && basePrice > 0
      ? (basePrice - product.discountPrice) / basePrice
      : 0

  // A pack always costs its own saved price, flash sale or not (lib/pricing.ts)
  if (size && isPackSize(size)) {
    const packPrice = size.discountPrice != null && size.discountPrice < size.price ? size.discountPrice : undefined
    return { currentPrice, currentDiscountPrice: packPrice, percentOff }
  }

  const currentDiscountPrice = product.flashSale
    ? getFlashPrice(currentPrice, product.flashSale)
    : size
    ? size.discountPrice ?? (percentOff > 0 ? Math.round(size.price * (1 - percentOff)) : undefined)
    : product.discountPrice
  return { currentPrice, currentDiscountPrice, percentOff }
}

// What Engage 360's productview and addtocart send beyond the cart item's own
// fields. Tags are the product's concerns and skin types, when it has any.
function getEngageDetails(product: Product): EngageProductDetails {
  return {
    description: product.description,
    category: product.category?.name,
    tags: [...(product.concerns ?? []), ...(product.skinTypes ?? [])],
  }
}

// ── Star renderer ─────────────────────────────────────────
function StarRating({ rating, size = 14 }: { rating: number; size?: number }) {
  return (
    <div className="flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((s) => (
        <Star
          key={s}
          style={{ width: size, height: size }}
          className={
            s <= Math.floor(rating)
              ? "fill-amber-400 text-amber-400"
              : s - 0.5 <= rating
              ? "fill-amber-200 text-amber-400"
              : "fill-gray-200 text-gray-300"
          }
        />
      ))}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════
//  COMPONENT
// ═══════════════════════════════════════════════════════════
interface ProductDetailClientProps {
  product: Product
  // What GET /api/products/[id]/reviews returns; null when the server couldn't load reviews
  initialReviews: { reviews: any[]; summary: any } | null
}

const ProductDetailClient = memo(function ProductDetailClient({ product, initialReviews }: ProductDetailClientProps) {
  const id = product._id
  const { data: session, status: sessionStatus } = useSession()
  const { toast } = useToast()
  const addItem = useCartStore((state) => state.addItem)
  const getTotalItems = useCartStore((state) => state.getTotalItems)
  const setBuyNowItem = useBuyNowStore((state) => state.setItem)
  const router = useRouter()
  // startingCheckout and checkoutScriptLoading drive the Shop Now / Buy Now button spinners
  const { initiateCheckout, starting: startingCheckout, scriptLoading: checkoutScriptLoading } = useShiprocketCheckout()

  // ── State ──────────────────────────────────────────────
  const [suggestedProducts, setSuggestedProducts] = useState<SuggestedProduct[]>([])
  const [quantity, setQuantity] = useState(1)
  const [selectedImage, setSelectedImage] = useState(0)
  // Opens on the first in-stock size, already in the server-rendered HTML
  const [selectedSize, setSelectedSize] = useState<Size | null>(() => getDefaultSize(product))
  // selectedSize is a single size or a pack; the size selector highlights the
  // single (the pack's base), the pack cards highlight selectedSize itself.
  const selectedIsPack = isPackSize(selectedSize)
  const indexOfSize = (s: Size | null) =>
    s ? (product.sizes ?? []).findIndex((x) => x.size === s.size && x.unit === s.unit) : -1
  const selectedIndex = indexOfSize(selectedSize)
  const selectedBaseIndex = selectedIsPack ? (selectedSize?.packBaseIndex ?? -1) : selectedIndex
  const [reviews] = useState<ProductReview[]>(() => (initialReviews?.reviews || []).map(parseProductReview))
  const [reviewSummary] = useState<ReviewSummary>(() => parseReviewSummary(initialReviews?.summary))
  const [submittingReview, setSubmittingReview] = useState(false)
  // The full reviews section (rating bars, the Write a Review form and the
  // reviews) is closed until the shopper opens it. It stays in the page HTML
  // while closed (only hidden), so the review text the server sends, which
  // search engines read, is unchanged.
  const [reviewsOpen, setReviewsOpen] = useState(false)
  const reviewsRef = useRef<HTMLElement>(null)
  const [ratingInput, setRatingInput] = useState<RatingKey | 0>(0)
  const [hoverRating, setHoverRating] = useState<RatingKey | 0>(0)
  const [comment, setComment] = useState("")
  const [userName, setUserName] = useState("")
  const [userEmail, setUserEmail] = useState("")
  const [activeTab, setActiveTab] = useState<"description" | "ingredients" | "benefits" | "usage">("description")
  const [showBulkOrderModal, setShowBulkOrderModal] = useState(false)
  const [wishlist, setWishlist] = useState(false)
  const [timeLeft, setTimeLeft] = useState<{ hours: number; minutes: number; seconds: number } | null>(null)
  const [isZooming, setIsZooming] = useState(false)
  const [zoomPosition, setZoomPosition] = useState({ x: 50, y: 50 })
  const imageContainerRef = useRef<HTMLDivElement>(null)
  const sliderRef = useRef<HTMLDivElement>(null)
  const thumbStripRef = useRef<HTMLDivElement>(null)

  const viewContentSentRef = useRef(false)
  const engageViewSentRef = useRef(false)


    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
  const container = imageContainerRef.current
  if (!container) return
  // Pause the zoom while the cursor is over a prev/next arrow so the slide change stays visible
  setIsZooming(!(e.target as Element).closest("button"))
  const rect = container.getBoundingClientRect()
  const x = ((e.clientX - rect.left) / rect.width) * 100
  const y = ((e.clientY - rect.top) / rect.height) * 100
  setZoomPosition({ x, y })
}

  // ── Image slider ───────────────────────────────────────
  // The slider's scroll position is the source of truth: swipes, arrows and
  // thumbnail clicks all scroll it, and handleSliderScroll derives the index.
  const scrollToImage = (idx: number) => {
    const slider = sliderRef.current
    if (!slider) return
    const target = Math.max(0, Math.min(idx, slider.children.length - 1))
    slider.scrollTo({ left: target * slider.clientWidth, behavior: "smooth" })
  }

  const handleSliderScroll = () => {
    const slider = sliderRef.current
    if (!slider || !slider.clientWidth) return
    setSelectedImage(Math.round(slider.scrollLeft / slider.clientWidth))
  }

  // Keep the active thumbnail centred in the strip (scrolls the strip only, never the page)
  useEffect(() => {
    const strip = thumbStripRef.current
    const thumb = strip?.children[selectedImage] as HTMLElement | undefined
    if (!strip || !thumb) return
    strip.scrollTo({
      left: thumb.offsetLeft - (strip.clientWidth - thumb.offsetWidth) / 2,
      behavior: "smooth",
    })
  }, [selectedImage])



      // ── Flash sale countdown ticker ─────────────────────────
      useEffect(() => {
        if (!product?.flashSale?.endsAt) {
          setTimeLeft(null)
          return
        }
        const tick = () => setTimeLeft(getTimeRemaining(product.flashSale!.endsAt))
        tick()
        const interval = setInterval(tick, 1000)
        return () => clearInterval(interval)
      }, [product?.flashSale?.endsAt])





  // ── Effects ────────────────────────────────────────────
  // ViewContent, once per product view, with the price on screen. The base
  // pixel is an afterInteractive script (components/analytics.tsx), so on a
  // fresh page load it may not exist yet when this runs at hydration.
  useEffect(() => {
    if (viewContentSentRef.current) return
    return whenPixelReady(() => {
      viewContentSentRef.current = true
      const shown = getSizePricing(product, getDefaultSize(product))
      trackViewContent(product._id, product.name, shown.currentDiscountPrice || shown.currentPrice)
    })
  }, [product])

  // Engage 360 productview, once per product view, with the same price as
  // ViewContent. The loader queues calls (lib/engage360.ts), but the session
  // is fetched after the page loads: waits for it, so a signed-in customer's
  // first name goes too.
  const signedInName = sessionStatus === "authenticated" ? session?.user?.name : null
  useEffect(() => {
    if (engageViewSentRef.current || sessionStatus === "loading") return
    engageViewSentRef.current = true
    const shown = getSizePricing(product, getDefaultSize(product))
    engageTrack(
      "productview",
      engageProduct({
        productId: product._id,
        name: product.name,
        price: shown.currentDiscountPrice || shown.currentPrice,
        fullPrice: shown.currentPrice,
        image: product.image || product.images?.[0],
        companySlug: product.company?.slug,
        firstname: firstNameOf(signedInName),
        ...getEngageDetails(product),
      })
    )
  }, [product, sessionStatus, signedInName])

  useEffect(() => {
    let mounted = true
    async function loadSuggested(companySlug: string, categorySlug?: string) {
  try {
    const data = await fetchWithCache<SuggestedProduct[]>(
      suggestedProductsCacheKey(companySlug, id, categorySlug),
      () => fetchSuggestedProductsAPI(companySlug, id, categorySlug),
      { ttlMs: TTL, maxAgeMs: MAX_AGE, backgroundRefresh: true, persistToStorage: true }
    )
    if (mounted) setSuggestedProducts(data)
  } catch (err) {
    console.error("Error fetching suggested products:", err)
  }
}
    if (product.company?.slug) loadSuggested(product.company.slug, product.category?.slug)
    return () => { mounted = false }
  }, [id, product.company?.slug, product.category?.slug])

  useEffect(() => {
    if (session?.user) {
      if (session.user.name) setUserName(session.user.name)
      if (session.user.email) setUserEmail(session.user.email)
    }
  }, [session])

  // ── Handlers ───────────────────────────────────────────
  const handleAddToCart = () => {
    if (!product) return
    if (getTotalItems() >= 5) { setShowBulkOrderModal(true); return }
    if (product.sizes && product.sizes.length > 0 && !selectedSize) {
      toast({ title: "Select a size", description: "Please choose a size before adding to cart.", variant: "destructive" })
      return
    }
    const stock = selectedSize ? selectedSize.stock : product.stock
    if (stock === 0) {
      toast({ title: "Out of stock", description: "This item is currently out of stock.", variant: "destructive" })
      return
    }
 addItem({
  productId: product._id,
  name: product.name,
  price: currentPrice,
  discountPrice: currentDiscountPrice,
  image: product.image,
  quantity,
  company: product.company || { name: "Unknown", slug: "unknown" },
  selectedSize: selectedSize
    ? { ...selectedSize, discountPrice: currentDiscountPrice }
    : undefined,
  // A pack keeps its own price, so it isn't a flash-sale item
  flashSale: selectedIsPack ? undefined : product.flashSale,
}, getEngageDetails(product))
    // addItem() fires the AddToCart pixel and Engage 360 addtocart events itself (lib/store/cart-store.ts)
    toast({ title: "Added to cart!", description: `${quantity} × ${product.name}${selectedSize ? ` (${sizeLabel(selectedSize)})` : ""} added.` })
    setQuantity(1)
  }

 const handleShopNow = (event: MouseEvent<HTMLButtonElement>) => {
  if (!product) return

  // ← removed: the !session?.user redirect block

  if (product.sizes && product.sizes.length > 0 && !selectedSize) {
    toast({
      title: "Select a size",
      description: "Please choose a size before purchasing.",
      variant: "destructive"
    })
    return
  }

  // Already starting checkout: don't start (or count) it a second time
  if (isOutOfStock || startingCheckout) return

  // Shop Now buys ONLY this size or pack and quantity. The saved cart is
  // never changed: the item is kept for this tab (lib/store/buy-now-store.ts),
  // replacing any earlier Shop Now choice, in case checkout falls back to our
  // own /checkout?buy-now=1. Shiprocket returns to /checkout/success/buy-now,
  // which leaves the saved cart alone too.
  const buyNowItem: CartItem = {
    productId: product._id,
    name: product.name,
    price: currentPrice,
    discountPrice: currentDiscountPrice,
    image: product.image,
    quantity,
    company: product.company || { name: "Unknown", slug: "unknown" },
    selectedSize: selectedSize
      ? { ...selectedSize, discountPrice: currentDiscountPrice }
      : undefined,
    flashSale: selectedIsPack ? undefined : product.flashSale,
  }
  setBuyNowItem(buyNowItem)
  // The same AddToCart events as before, once per click
  trackAddToCartEvents(buyNowItem, getEngageDetails(product))
  initiateCheckout(event, [buyNowItem], "/checkout?buy-now=1", "/checkout/success/buy-now")
}

  const handleSubmitReview = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!id) return
    if (!session?.user?.id) {
      toast({ title: "Login required", description: "Please sign in to submit a review.", variant: "destructive" })
      return
    }
    if (!ratingInput || ratingInput < 1 || ratingInput > 5) {
      toast({ title: "Rating required", description: "Please select a star rating.", variant: "destructive" })
      return
    }
    if (!comment.trim()) {
      toast({ title: "Comment required", description: "Please enter your review.", variant: "destructive" })
      return
    }
    if (!userName.trim() || !userEmail.trim()) {
      toast({ title: "Details required", description: "Please provide your name and email.", variant: "destructive" })
      return
    }
    // The Submit button shows the spinner; no full-screen overlay
    setSubmittingReview(true)
    try {
      const res = await fetch(`/api/products/${id}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating: ratingInput, comment, userName, userEmail }),
      })
      if (!res.ok) {
        const error = await res.json().catch(() => ({ error: "Failed to submit review" }))
        toast({ title: "Review failed", description: error.error || "Could not submit review", variant: "destructive" })
        return
      }
      const data = await res.json()
      setRatingInput(0)
      setHoverRating(0)
      setComment("")
        toast({
          title: "Review submitted!",
          description: "Thank you! Your review will appear after our team verifies it.",
        })

    } catch (err) {
      toast({ title: "Review failed", description: "Could not submit review.", variant: "destructive" })
    } finally {
      setSubmittingReview(false)
    }
  }

  // The "N reviews" link by the name, and a #reviews link from elsewhere,
  // open the section and scroll to it
  const showReviews = useCallback(() => {
    setReviewsOpen(true)
    requestAnimationFrame(() => reviewsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }))
  }, [])

  useEffect(() => {
    if (window.location.hash === "#reviews") showReviews()
  }, [showReviews])

  const ratingPercentage = useCallback(
    (rating: RatingKey) => {
      if (!reviewSummary.total) return 0
      return Math.round((reviewSummary.ratingCounts[rating] / reviewSummary.total) * 100)
    },
    [reviewSummary]
  )

  // ── Derived ────────────────────────────────────────────
      const { currentPrice, currentDiscountPrice, percentOff } = product
        ? getSizePricing(product, selectedSize)
        : { currentPrice: 0, currentDiscountPrice: undefined, percentOff: 0 }
      const displayPrice = currentDiscountPrice || currentPrice
      // A size with its own sale price (e.g. a 3+1 pack) isn't priced by the
      // product's sale %, so its badge comes from the prices on screen
      const sizeHasOwnSalePrice = selectedSize?.discountPrice != null
      const discount = selectedIsPack
  ? percentOffOf(currentPrice, displayPrice)
  : product?.flashSale
  ? Math.round(product.flashSale.discountPercent)
  : !sizeHasOwnSalePrice && product?.salePercentage != null && product.salePercentage > 0
  ? Math.round(product.salePercentage)
  : currentDiscountPrice
  ? Math.round(((currentPrice - currentDiscountPrice) / currentPrice) * 100)
  : 0
      const hasSizes = product?.sizes && product.sizes.length > 0
      // Size selector: single sizes only; packs appear as cards below it
      const singleSizes = shopperSizesWithIndex(product?.sizes)
      const packOptions = selectedBaseIndex >= 0 ? getPackOptions(product, selectedBaseIndex) : []
      const firstBuyablePack = (baseIndex: number) => getPackOptions(product, baseIndex).find((o) => o.packOf > 1 && !o.outOfStock)
      const isOutOfStock = hasSizes ? !selectedSize || selectedSize.stock <= 0 : (product?.stock ?? 0) <= 0
      // Spinner while checkout starts or the widget script is still loading
      // (the button stays clickable for the latter — the tap waits for it)
      const checkoutBusy = !isOutOfStock && (startingCheckout || checkoutScriptLoading)

  // No loading or "not found" states here: page.tsx renders this only once it
  // has the product, and answers 404 itself (error.tsx covers a failed load).

  const allImages = [
  ...(product.images || []),
  product.image,
].filter((img): img is string => typeof img === "string" && img.trim().length > 0)

const currentImage =
  allImages[selectedImage] || allImages[0] || null

  // ═══════════════════════════════════════════════════════
  //  RENDER
  // ═══════════════════════════════════════════════════════
  return (
    <main className="min-h-screen" style={{ backgroundColor: "#f7faf7" }}>

      {/* ── CATEGORY HEADING ── */}
      <div
        className="text-center py-5 border-b"
        style={{ backgroundColor: "#ffffff", borderColor: "#e2ece3" }}
      >
        <h2 className="text-xl font-semibold tracking-wide" style={{ color: "#1e3a28" }}>
          {product.category?.name ?? "Product"}
        </h2>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 lg:py-12">

        {/* ══════════════════════════════════════════════ */}
        {/* TOP SECTION: Images + Product Info            */}
        {/* ══════════════════════════════════════════════ */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-14 items-start">

          {/* ── LEFT: Image Gallery ── */}
          <div className="space-y-4">

            {/* Main image */}
            <div
  ref={imageContainerRef}
  className="relative overflow-hidden rounded-2xl border cursor-zoom-in"
  style={{
    backgroundColor: "#ffffff",
    borderColor: "#dde8de",
    aspectRatio: "1 / 1",
  }}
  onMouseEnter={() => setIsZooming(true)}
  onMouseLeave={() => setIsZooming(false)}
  onMouseMove={handleMouseMove}
>
  {discount > 0 && (
    <div
      className="absolute top-4 left-4 z-10 text-xs font-bold px-3 py-1.5 rounded-full"
      style={{ backgroundColor: "#1e3a28", color: "#ffffff" }}
    >
      {discount}% OFF
    </div>
  )}

  {/* Product tag — flat label, top-right (lib/product-tags.ts) */}
  <ProductTagLabel
    tag={resolveProductTag(product)}
    size="page"
    className="absolute right-4 top-4 z-10 max-w-[calc(100%-8rem)]"
  />

  {allImages.length > 0 ? (
    // Swipeable track (native scroll-snap). The badges, zoom overlay and arrows are
    // siblings of this track, so they stay fixed on top while the slides scroll.
    <div
      ref={sliderRef}
      onScroll={handleSliderScroll}
      className="scrollbar-hide absolute inset-0 flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain"
    >
      {allImages.map((img, idx) => (
        <div key={idx} className="relative h-full min-w-full snap-center">
          <Image
            src={`${img}?v=${product._id.slice(-6)}`}
            alt={product.name}
            fill
            sizes="(max-width: 1024px) 100vw, (max-width: 1280px) 50vw, 640px"
            className="object-contain"
            priority={idx === 0} // first slide eager; the rest lazy-load (next/image default)
          />
        </div>
      ))}
    </div>
  ) : (
    <div className="flex h-full items-center justify-center text-gray-400">
      No image available
    </div>
  )}

  {/* Zoom overlay — desktop only, appears on hover, pans with cursor */}
  {currentImage && (
    <div
      className="absolute inset-0 pointer-events-none transition-opacity duration-150 hidden lg:block"
      style={{
        opacity: isZooming ? 1 : 0,
        backgroundImage: `url(${currentImage}?v=${product._id.slice(-6)})`,
        backgroundRepeat: "no-repeat",
        backgroundSize: "220%",   // ← increase for a stronger zoom, decrease for subtler
        backgroundPosition: `${zoomPosition.x}% ${zoomPosition.y}%`,
        backgroundColor: "#ffffff",
      }}
    />
  )}

  {/* Prev / Next arrows — hidden on the first / last image (so never shown for a single image) */}
  {selectedImage > 0 && (
    <button
      onClick={() => scrollToImage(selectedImage - 1)}
      className="absolute left-3 top-1/2 z-20 -translate-y-1/2 w-9 h-9 lg:w-10 lg:h-10 rounded-full bg-white/90 hover:bg-white border shadow-sm flex items-center justify-center cursor-pointer transition-colors"
      style={{ borderColor: "#dde8de" }}
      aria-label="Previous image"
    >
      <ChevronLeft className="w-4 h-4 lg:w-5 lg:h-5" style={{ color: "#1e3a28" }} />
    </button>
  )}
  {selectedImage < allImages.length - 1 && (
    <button
      onClick={() => scrollToImage(selectedImage + 1)}
      className="absolute right-3 top-1/2 z-20 -translate-y-1/2 w-9 h-9 lg:w-10 lg:h-10 rounded-full bg-white/90 hover:bg-white border shadow-sm flex items-center justify-center cursor-pointer transition-colors"
      style={{ borderColor: "#dde8de" }}
      aria-label="Next image"
    >
      <ChevronRight className="w-4 h-4 lg:w-5 lg:h-5" style={{ color: "#1e3a28" }} />
    </button>
  )}
</div>

            {/* Thumbnails */}
            {allImages.length > 1 && (
              <div ref={thumbStripRef} className="relative flex gap-3 overflow-x-auto pb-1">
                {allImages.filter(Boolean).map((img, idx) => (
                  <button
                    key={idx}
                    onClick={() => scrollToImage(idx)}
                    className="relative flex-shrink-0 w-14 h-14 sm:w-20 sm:h-20 rounded-xl border-2 overflow-hidden transition-all duration-150"
                    style={{
                      backgroundColor: "#ffffff",
                      borderColor: selectedImage === idx ? "#2a5c3a" : "#dde8de",
                      transform: selectedImage === idx ? "scale(1.05)" : "scale(1)",
                    }}
                  >
                    <Image src={img} alt={`View ${idx + 1}`} fill sizes="(max-width: 640px) 56px, 80px" className="object-cover" />
                  </button>
                ))}
              </div>
            )}

            {/* Amazon — mobile only; desktop keeps its own copy in the info column.
                The wishlist heart moved beside the product name. */}
            {product.amazonUrl && (
              <div className="sm:hidden flex gap-2">
                <a
                  href={buildAmazonLink(product.amazonUrl)}
                  target="_blank"
                  rel="noopener noreferrer sponsored"
                  className="flex-1 flex items-center justify-center gap-2 h-11 rounded-xl text-xs font-semibold border-2 transition-all duration-150 active:scale-95"
                  style={{
                    backgroundColor: "#fff8ee",
                    borderColor: "#f0c14b",
                    color: "#111827",
                  }}
                >
                  <Image src="https://upload.wikimedia.org/wikipedia/commons/a/a9/Amazon_logo.svg" alt="" width={56} height={17} className="object-contain" />
                  Buy on Amazon
                </a>
              </div>
            )}

            {/* Product Description card (visible on desktop below images) */}
            <div
              className="hidden lg:block rounded-2xl border p-6 space-y-3"
              style={{ backgroundColor: "#f0f7f0", borderColor: "#d2e8d4" }}
            >
              <div className="flex items-center gap-3">
                <div
                  className="w-10 h-10 rounded-xl flex items-center justify-center"
                  style={{ backgroundColor: "#d2e8d4" }}
                >
                  <Package className="w-5 h-5" style={{ color: "#1e3a28" }} />
                </div>
                <h3 className="text-base font-semibold" style={{ color: "#1e3a28" }}>
                  Product Description
                </h3>
              </div>
             <ProductSections
  data={{
    whyYoullLoveIt:  product.whyYoullLoveIt,
    suitableFor:     product.suitableFor,
    fragranceExp:    product.fragranceExp,
    whoIsItFor:      product.whoIsItFor,
    skinHairConcern: product.skinHairConcern,
    expectedResults: product.expectedResults,
    ingredients:     product.ingredients,
    keyIngredients:  product.keyIngredients,
  }}
/>
            </div>
          </div>

          {/* ── RIGHT: Product Info ── */}
          <div className="space-y-4 sm:space-y-6 lg:sticky lg:top-24 lg:self-start">

            {/* Brand + Name */}
            <div>
              {/* {product.company?.name && (
                <p
                  className="text-xs font-bold tracking-widest uppercase mb-2"
                  style={{ color: "#2a5c3a" }}
                >
                  {product.company.name}
                </p>
              )} */}
              <div className="flex items-start gap-2">
                <h2 className="min-w-0 flex-1 text-xl md:text-2xl lg:text-3xl font-bold leading-tight" style={{ color: "#1e3a28" }}>
                  {product.name}
                </h2>
                {/* Wishlist heart beside the name, at every width. 44px tap area;
                    the negative margin centres it on the first line. */}
                <WishlistButton
                  productId={product._id}
                  productName={product.name}
                  productPrice={displayPrice}
                  className="-mt-2.5 md:-mt-2 lg:-mt-1 -mr-2 flex h-11 w-11 flex-shrink-0 items-center justify-center"
                />
              </div>
              <ProductDescription description={product.description} className="mt-2" />
            </div>

            {/* Rating row */}
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-base font-bold" style={{ color: "#1e3a28" }}>
                {reviewSummary.averageRating.toFixed(1)}
              </span>
              <StarRating rating={reviewSummary.averageRating} size={16} />
              <a
                href="#reviews"
                onClick={(e) => {
                  e.preventDefault()
                  showReviews()
                }}
                aria-controls="reviews-panel"
                className="text-sm underline underline-offset-2"
                style={{ color: "#2a5c3a" }}
              >
                {reviewSummary.total} review{reviewSummary.total !== 1 ? "s" : ""}
              </a>
              <span
                className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full"
                style={{ backgroundColor: "#e0f0e4", color: "#1e6636" }}
              >
                <BadgeCheck className="w-3.5 h-3.5" />
                Verified
              </span>
            </div>

{/* Price */}
<div
  className="rounded-2xl border p-4 sm:p-5 space-y-1"
  style={{ backgroundColor: "#ffffff", borderColor: "#dde8de" }}
>
  {product.flashSale && timeLeft && (
    <div
      className="relative overflow-hidden rounded-2xl mb-4 p-4"
      style={{
        background: "linear-gradient(135deg, #E4432B 0%, #c0301c 100%)",
        boxShadow: "0 8px 24px rgba(228,67,43,0.35)",
      }}
    >
      <div
        className="absolute inset-0 opacity-30"
        style={{
          background: "linear-gradient(120deg, transparent 30%, rgba(255,255,255,0.5) 50%, transparent 70%)",
          backgroundSize: "200% 100%",
          animation: "shine 2.5s linear infinite",
        }}
      />
      <style>{`
        @keyframes shine {
          0% { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
      `}</style>

      <div className="relative flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2.5">
          <div
            className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 animate-pulse"
            style={{ backgroundColor: "rgba(255,255,255,0.2)" }}
          >
            <Zap className="w-5 h-5 text-white fill-white" />
          </div>
          <div>
            <p className="text-white font-extrabold text-sm leading-tight">
              {product.flashSale.saleName || "Flash Sale"}
            </p>
            <p className="text-white/80 text-xs font-medium">
              {product.flashSale.discountPercent}% off — limited time only
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Clock className="w-3.5 h-3.5 text-white/70 mr-0.5" />
          {[
            { value: timeLeft.hours, label: "h" },
            { value: timeLeft.minutes, label: "m" },
            { value: timeLeft.seconds, label: "s" },
          ].map((unit, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <div
                className="rounded-lg px-2.5 py-1.5 min-w-[42px] text-center"
                style={{ backgroundColor: "rgba(0,0,0,0.25)" }}
              >
                <span className="text-white font-mono font-extrabold text-base tabular-nums">
                  {String(unit.value).padStart(2, "0")}
                </span>
                <span className="text-white/70 text-[10px] font-semibold ml-0.5">{unit.label}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )}

  <div className="flex items-baseline gap-3 flex-wrap">
    <span className="text-4xl font-extrabold" style={{ color: "#1e3a28" }}>
      ₹{displayPrice}
    </span>
    {currentDiscountPrice && (
      <span className="text-xl line-through" style={{ color: "#9cad9e" }}>
        ₹{currentPrice}
      </span>
    )}
    {discount > 0 && (
      <span
        className="text-sm font-semibold px-2.5 py-1 rounded-full border border-none bg-yellow-400 text-black"
       
      >
        {discount}% off
      </span>
    )}
  </div>
  <p className="text-xs" style={{ color: "#6b7c70" }}>Inclusive of all taxes</p>
</div>

            {/* Size selector */}
            {hasSizes && (
              <div>
                <div className="mb-3">
  <p className="text-sm font-semibold" style={{ color: "#1e3a28" }}>
    Select Size
  </p>
</div>
                <div className="flex flex-wrap gap-2.5">
                  {singleSizes.map(({ size, index: idx }) => {
                    const isSel = idx === selectedBaseIndex
                    // A sold-out single stays selectable while one of its packs is in stock
                    const packInStock = size.stock <= 0 ? firstBuyablePack(idx) : undefined
                    const oos = size.stock <= 0 && !packInStock
                   const displaySize = size.size.includes(size.unit)
  ? size.size
  : `${size.size}${size.unit}`;
                  
                    return (
                      <button
                        key={idx}
                        onClick={() => !oos && setSelectedSize(packInStock ? packInStock.size : size)}
                        disabled={oos}
                        className="px-4 sm:px-5 py-2.5 rounded-xl text-sm font-medium border-2 transition-all duration-150"
                        style={{
                          backgroundColor: isSel ? "#1e3a28" : "#ffffff",
                          borderColor: isSel ? "#1e3a28" : "#c8dac9",
                          color: isSel ? "#ffffff" : oos ? "#b0c0b1" : "#1e3a28",
                          opacity: oos ? 0.5 : 1,
                          textDecoration: oos ? "line-through" : "none",
                          cursor: oos ? "not-allowed" : "pointer",
                        }}
                      >
                       {displaySize}
                        {product.flashSale
                          ? ` – ₹${getFlashPrice(size.price, product.flashSale)}`
                          : size.discountPrice
                          ? ` – ₹${size.discountPrice}`
                          : percentOff > 0
                          ? ` – ₹${Math.round(size.price * (1 - percentOff))}`
                          : ` – ₹${size.price}`}
                      </button>
                    )
                  })}
                </div>
                {/* Packs of the selected size — only when it has any to show */}
                {packOptions.length > 1 && (
                  <PackCards
                    className="mt-3"
                    options={packOptions}
                    selectedIndex={selectedIndex}
                    onSelect={(option) => setSelectedSize(option.size)}
                  />
                )}
              </div>
            )}

            {/* Quantity + stock */}
            <div>
              <p className="text-sm font-semibold mb-3" style={{ color: "#1e3a28" }}>
                Quantity
              </p>
              <div className="flex items-center gap-4 flex-wrap">
                <div
                  className="flex items-center border-2 rounded-xl overflow-hidden"
                  style={{ borderColor: "#c8dac9", backgroundColor: "#ffffff" }}
                >
                  <button
                    onClick={() => setQuantity(Math.max(1, quantity - 1))}
                    className="w-11 h-11 flex items-center justify-center text-xl font-bold transition-colors"
                    style={{ color: "#1e3a28" }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#f0f7f0")}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                  >
                    −
                  </button>
                  <span className="w-12 text-center text-base font-bold" style={{ color: "#1e3a28" }}>
                    {quantity}
                  </span>
                  <button
                    onClick={() => setQuantity(quantity + 1)}
                    className="w-11 h-11 flex items-center justify-center text-xl font-bold transition-colors"
                    style={{ color: "#1e3a28" }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#f0f7f0")}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
                  >
                    +
                  </button>
                </div>
                <div className="flex items-center gap-2 text-sm font-medium" style={{ color: "#1e6636" }}>
                  <span className="w-2 h-2 rounded-full inline-block" style={{ backgroundColor: "#1e6636" }} />
                  {isOutOfStock ? "Out of stock" : "In stock"}
                </div>
              </div>
            </div>

            {/* CTA buttons — desktop only; mobile uses the permanent sticky bottom bar instead */}
            <div className="hidden sm:block space-y-3">
              <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">


                <button
                  onClick={handleAddToCart}
                  disabled={isOutOfStock}
                  className="flex-1 flex items-center justify-center gap-2.5 py-3 sm:py-4 rounded-xl text-base font-semibold transition-all duration-150 active:scale-95"
                  style={{
                    backgroundColor: isOutOfStock ? "#c8dac9" : "#1e3a28",
                    color: "#ffffff",
                    cursor: isOutOfStock ? "not-allowed" : "pointer",
                  }}
                >
                  <ShoppingCart className="w-5 h-5" />
                  Add to Cart
                </button>
                <button
                  disabled={isOutOfStock || startingCheckout}
                  aria-busy={checkoutBusy}
                  className="flex-1 flex items-center justify-center gap-2.5 py-3 sm:py-4 rounded-xl text-base font-semibold border-2 transition-all duration-150 active:scale-95"
                  style={{
                    backgroundColor: isOutOfStock ? "#f0f7f0" : "#2a5c3a",
                    borderColor: isOutOfStock ? "#c8dac9" : "#2a5c3a",
                    color: "#ffffff",
                    cursor: isOutOfStock ? "not-allowed" : startingCheckout ? "wait" : "pointer",
                  }}
                  onClick={handleShopNow}
                >
                  {checkoutBusy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Zap className="w-5 h-5" />}
                  Shop Now
                </button>
              </div>

              {product.amazonUrl && (
                <a
                  href={buildAmazonLink(product.amazonUrl)}
                  target="_blank"
                  rel="noopener noreferrer sponsored"
                  className="w-full flex items-center justify-center gap-2.5 py-2.5 sm:py-3.5 rounded-xl text-sm font-semibold border-2 transition-all duration-150 active:scale-95"
                  style={{
                    backgroundColor: "#fff8ee",
                    borderColor: "#f0c14b",
                    color: "#111827",
                  }}
                >
                  <Image src="https://upload.wikimedia.org/wikipedia/commons/a/a9/Amazon_logo.svg" alt="" width={72} height={22} className="object-contain" />
                  Buy this product on Amazon
                </a>
              )}
            </div>

            {/* Set per product in admin; nothing here when it's off or has no image */}
            <ProductBanner banner={product.banner} />

            {/* Trust badges: one row of three at every width. Below md they're compact
                and Easy Return comes first; every md: value matches what sm: set before,
                so md and up render exactly as they did. */}
            <div className="grid grid-cols-3 gap-1.5 md:gap-3">
              {[
                { icon: <Truck className="w-3.5 h-3.5 md:w-5 md:h-5" />, title: "Free Delivery", sub: "Orders ₹650+" },
                { icon: <RotateCcw className="w-3.5 h-3.5 md:w-5 md:h-5" />, title: "Easy Return", sub: "7 Day Policy", order: "order-first md:order-none" },
                { icon: <Package className="w-3.5 h-3.5 md:w-5 md:h-5" />, title: "Bulk Purchase", sub: "Get Special Offers" },
              ].map((b) => (
                <div
                  key={b.title}
                  className={`min-w-0 rounded-2xl border px-1.5 py-2.5 md:p-4 flex flex-col items-center text-center gap-1 md:gap-2 ${b.order ?? ""}`}
                  style={{ backgroundColor: "#ffffff", borderColor: "#dde8de" }}
                >
                  <div
                    className="w-6 h-6 md:w-9 md:h-9 rounded-xl flex items-center justify-center"
                    style={{ backgroundColor: "#e0f0e4", color: "#1e3a28" }}
                  >

                    {b.icon}
                  </div>
                  <div>
                    <p className="text-[11px] md:text-xs font-semibold leading-tight" style={{ color: "#1e3a28" }}>
                      {b.title}
                    </p>
                    <p className="text-[10px] md:text-xs leading-tight mt-0.5" style={{ color: "#6b7c70" }}>
                      {b.sub}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── Mobile description ── */}
        <div
          className="lg:hidden mt-6 sm:mt-8 rounded-2xl border p-4 sm:p-5 space-y-2 sm:space-y-3"
          style={{ backgroundColor: "#f0f7f0", borderColor: "#d2e8d4" }}
        >
          <div className="flex items-center gap-2 sm:gap-3">
            <div
              className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center"
              style={{ backgroundColor: "#d2e8d4" }}
            >
              <Leaf className="w-4 h-4 sm:w-5 sm:h-5" style={{ color: "#1e3a28" }} />
            </div>
            <h3 className="text-sm sm:text-base font-semibold" style={{ color: "#1e3a28" }}>
              Product Description
            </h3>
          </div>
         <ProductSections
  data={{
    whyYoullLoveIt:  product.whyYoullLoveIt,
    suitableFor:     product.suitableFor,
    fragranceExp:    product.fragranceExp,
    whoIsItFor:      product.whoIsItFor,
    skinHairConcern: product.skinHairConcern,
    expectedResults: product.expectedResults,
    ingredients:     product.ingredients,
    keyIngredients:  product.keyIngredients,
  }}
/>
        </div>


        {/* ══════════════════════════════════════════════ */}
        {/* TABS SECTION                                  */}
        {/* ══════════════════════════════════════════════ */}
       

        {/* ══════════════════════════════════════════════ */}
        {/* REVIEWS SECTION                               */}
        {/* ══════════════════════════════════════════════ */}
        <section id="reviews" ref={reviewsRef} className="mt-10 scroll-mt-28">
          <div
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-2xl border p-4 sm:p-6"
            style={{ backgroundColor: "#ffffff", borderColor: "#dde8de" }}
          >
            <div className="min-w-0">
              <h2 className="text-xl sm:text-2xl font-bold" style={{ color: "#1e3a28" }}>
                Customer Reviews
              </h2>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-2xl sm:text-3xl font-extrabold leading-none" style={{ color: "#1e3a28" }}>
                  {reviewSummary.averageRating.toFixed(1)}
                </span>
                <StarRating rating={reviewSummary.averageRating} size={18} />
                <span className="text-sm" style={{ color: "#6b7c70" }} data-review-count>
                  {reviewSummary.total} review{reviewSummary.total !== 1 ? "s" : ""}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setReviewsOpen((open) => !open)}
              aria-expanded={reviewsOpen}
              aria-controls="reviews-panel"
              className="w-full sm:w-auto rounded-xl border-2 px-6 py-3 text-sm font-semibold transition-all active:scale-95"
              style={{ borderColor: "#1e3a28", color: reviewsOpen ? "#1e3a28" : "#ffffff", backgroundColor: reviewsOpen ? "#ffffff" : "#1e3a28" }}
            >
              {reviewsOpen ? "Hide reviews" : "See reviews"}
            </button>
          </div>

          <div id="reviews-panel" hidden={!reviewsOpen} className="mt-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

            {/* Summary */}
            <div
              className="rounded-2xl border p-6 space-y-5"
              style={{ backgroundColor: "#ffffff", borderColor: "#dde8de" }}
            >
              <div className="flex items-end gap-4">
                <span className="text-4xl sm:text-5xl md:text-6xl font-extrabold leading-none" style={{ color: "#1e3a28" }}>
                  {reviewSummary.averageRating.toFixed(1)}
                </span>
                <div>
                  <StarRating rating={reviewSummary.averageRating} size={20} />
                  <p className="text-sm mt-1" style={{ color: "#6b7c70" }}>
                    {reviewSummary.total} Reviews
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                {([5, 4, 3, 2, 1] as RatingKey[]).map((r) => (
                  <div key={r} className="flex items-center gap-3 text-sm">
                    <span className="w-4 text-right" style={{ color: "#6b7c70" }}>
                      {r}
                    </span>
                    <div
                      className="flex-1 h-2 rounded-full overflow-hidden"
                      style={{ backgroundColor: "#e8f0e9" }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{
                          width: `${ratingPercentage(r)}%`,
                          backgroundColor: r >= 4 ? "#2a5c3a" : r === 3 ? "#f59e0b" : "#ef4444",
                        }}
                      />
                    </div>
                    <span className="w-8 text-xs" style={{ color: "#6b7c70" }}>
                      {ratingPercentage(r)}%
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Write review form */}
            <div
              className="rounded-2xl border p-6"
              style={{ backgroundColor: "#ffffff", borderColor: "#dde8de" }}
            >
              <h3 className="font-semibold text-base mb-4" style={{ color: "#1e3a28" }}>
                Write a Review
              </h3>
              <form onSubmit={handleSubmitReview} className="space-y-4">
                {/* Star input */}
                <div>
                  <p className="text-xs font-medium mb-2" style={{ color: "#6b7c70" }}>
                    Your Rating
                  </p>
                  <div className="flex gap-1">
                    {[1, 2, 3, 4, 5].map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setRatingInput(s as RatingKey)}
                        onMouseEnter={() => setHoverRating(s as RatingKey)}
                        onMouseLeave={() => setHoverRating(0)}
                        className="transition-transform hover:scale-110"
                      >
                        <Star
                          className={`w-7 h-7 ${
                            s <= (hoverRating || ratingInput)
                              ? "fill-amber-400 text-amber-400"
                              : "fill-gray-200 text-gray-300"
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    placeholder="Your name"
                    value={userName}
                    onChange={(e) => setUserName(e.target.value)}
                    className="px-3 py-2.5 text-sm rounded-xl border outline-none focus:ring-2"
                    style={{
                      borderColor: "#c8dac9",
                      focusRingColor: "#1e3a28",
                    } as React.CSSProperties}
                  />
                  <input
                    type="email"
                    placeholder="Email"
                    value={userEmail}
                    onChange={(e) => setUserEmail(e.target.value)}
                    className="px-3 py-2.5 text-sm rounded-xl border outline-none"
                    style={{ borderColor: "#c8dac9" }}
                  />
                </div>

                <textarea
                  placeholder="Share your experience..."
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  rows={3}
                  className="w-full px-3 py-2.5 text-sm rounded-xl border outline-none resize-none"
                  style={{ borderColor: "#c8dac9" }}
                />

                <button
                  type="submit"
                  disabled={submittingReview}
                  aria-busy={submittingReview}
                  className="w-full py-3 rounded-xl text-sm font-semibold transition-all active:scale-95 flex items-center justify-center gap-2"
                  style={{
                    backgroundColor: submittingReview ? "#c8dac9" : "#1e3a28",
                    color: "#ffffff",
                    cursor: submittingReview ? "wait" : "pointer",
                  }}
                >
                  {submittingReview && <Loader2 className="w-4 h-4 animate-spin" />}
                  {submittingReview ? "Submitting…" : "Submit Review"}
                </button>
              </form>
            </div>

            {/* Review list */}
            <div className="space-y-4">
              {reviews.slice(0, 4).map((review) => (
                    <div
                      key={review.id}
                      className="rounded-2xl border p-4 space-y-2"
                      style={{ backgroundColor: "#f7faf7", borderColor: "#dde8de" }}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <div
                            className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold"
                            style={{ backgroundColor: "#1e3a28", color: "#ffffff" }}
                          >
                            {review.userName.charAt(0).toUpperCase()}
                          </div>
                          <span className="text-sm font-semibold" style={{ color: "#1e3a28" }}>
                            {review.userName}
                          </span>
                        </div>
                        <span className="text-xs" style={{ color: "#9cad9e" }}>
                          {review.createdAt
                            ? new Date(review.createdAt).toLocaleDateString("en-IN", {
                                month: "short",
                                year: "numeric",
                                // Fixed zone so the server-rendered month matches the browser's
                                timeZone: "Asia/Kolkata",
                              })
                            : ""}
                        </span>
                      </div>

                      <StarRating rating={review.rating} size={13} />

                      <p className="text-sm leading-relaxed" style={{ color: "#4a5e50" }}>
                        {review.comment}
                      </p>

                      {review.reply && (
                        <div
                          className="mt-2 rounded-xl p-3 text-xs"
                          style={{ backgroundColor: "#e0f0e4", color: "#1e4d2e" }}
                        >
                          <span className="font-semibold">Nezal · </span>
                          {review.reply.message}
                        </div>
                      )}
                    </div>
                  ))}
              {reviews.length === 0 && (
                <div
                  className="rounded-2xl border p-6 text-center text-sm"
                  style={{ borderColor: "#dde8de", color: "#6b7c70" }}
                >
                  No reviews yet. Be the first to review!
                </div>
              )}
            </div>
          </div>
          </div>
        </section>

        {/* ══════════════════════════════════════════════ */}
        {/* SUGGESTED PRODUCTS                            */}
        {/* ══════════════════════════════════════════════ */}
      {/* SUGGESTED PRODUCTS */}
{suggestedProducts.length > 0 && (
  <section className="mt-14">
    <h2 className="text-2xl font-bold mb-6" style={{ color: "#1e3a28" }}>
      You May Also Like
    </h2>
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
      {suggestedProducts.map((p) => (
        <ProductCard
        key={p._id}
        id={p._id}
        name={p.name}
        price={p.price}
        discountPrice={p.discountPrice}
        salePercentage={p.flashSale?.discountPercent ?? p.salePercentage}
        image={p.image}
        company={p.company}
        stock={p.stock}
        sizes={p.sizes}
        flashSale={p.flashSale}
        isBestSeller={p.isBestSeller}
        productTag={p.productTag}
        productTagText={p.productTagText}
        productTagStyle={p.productTagStyle}
      />
      ))}
    </div>
  </section>
)}

        {/* FAQ */}
        <div className="mt-14">
          <FAQ />
        </div>

        {/* Spacer so the mobile sticky CTA bar doesn't cover the last section */}
        <div className="sm:hidden" style={{ height: "calc(4.5rem + env(safe-area-inset-bottom))" }} aria-hidden="true" />
      </div>

      {/* Mobile permanent sticky Add to Cart / Buy Now bar — reuses the same handlers/state as the desktop CTA buttons */}
      <div
        className="sm:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t"
        style={{
          borderColor: "#dde8de",
          boxShadow: "0 -2px 12px rgba(0,0,0,0.08)",
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <div className="flex gap-2 px-4 pt-3 pb-3">
          <button
            onClick={handleAddToCart}
            disabled={isOutOfStock}
            className="flex-[1.6] flex items-center justify-center gap-1.5 h-12 rounded-xl text-xs font-semibold transition-all duration-150 active:scale-95"
            style={{
              backgroundColor: isOutOfStock ? "#c8dac9" : "#1e3a28",
              color: "#ffffff",
              cursor: isOutOfStock ? "not-allowed" : "pointer",
            }}
          >
            <ShoppingCart className="w-4 h-4 flex-shrink-0" />
            <span className="whitespace-nowrap">Add to Cart – ₹{displayPrice}</span>
          </button>
          <button
            onClick={handleShopNow}
            disabled={isOutOfStock || startingCheckout}
            aria-busy={checkoutBusy}
            className="flex-1 flex items-center justify-center gap-1.5 h-12 rounded-xl text-sm font-semibold border-2 transition-all duration-150 active:scale-95"
            style={{
              backgroundColor: isOutOfStock ? "#f0f7f0" : "#2a5c3a",
              borderColor: isOutOfStock ? "#c8dac9" : "#2a5c3a",
              color: "#ffffff",
              cursor: isOutOfStock ? "not-allowed" : startingCheckout ? "wait" : "pointer",
            }}
          >
            {checkoutBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
            Buy Now
          </button>
        </div>
      </div>
    </main>
  )
})

ProductDetailClient.displayName = "ProductDetailClient"
export default ProductDetailClient