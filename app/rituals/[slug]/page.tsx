"use client"
// app/rituals/[slug]/page.tsx
//
// Public ritual detail page — hero, ordered routine steps, and the
// curated product list for this ritual. Mirrors the structure of
// app/concerns/[slug]/page.tsx.

import React, { useEffect, useState } from "react"
import Link from "next/link"
import Image from "next/image"
import { useParams } from "next/navigation"
import { ChevronRight, Home, Sparkles } from "lucide-react"
import RitualProductCard from "@/components/RitualProductCard"
import { useCartStore } from "@/lib/store/cart-store"
import { useToast } from "@/hooks/use-toast"
import { ShoppingBag, Phone } from "lucide-react"
import { BULK_ORDER_LIMIT } from "@/lib/config"
import { shopperSizes } from "@/lib/product-packs"
import type { RitualSizeChoice } from "@/lib/ritual-products"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"

interface RitualStep {
  stepNumber: number
  title: string
  description: string
  productId?: { _id: string; name: string; slug: string; image?: string } | null
}

interface RitualProduct {
  _id: string
  name: string
  slug: string
  price: number
  discountPrice?: number
  image?: string
  images?: string[]
  variantLabel?: string
  skinTypes?: string[]
  concerns?: string[]
  keyIngredients?: { name: string; benefit: string }[]
  sizes?: any[]
  stock?: number
  productTag?: string
  productTagText?: string
  productTagStyle?: string
  // Chosen in the ritual's admin form; absent = the shopper picks a size
  ritualSize?: RitualSizeChoice
  ritualImage?: string
  company: { name: string; slug: string }
}

interface Ritual {
  _id: string
  name: string
  slug: string
  tagline: string
  description: string
  heroImage: string
  color: string
  steps: RitualStep[]
  idealFor: string[]
  products: RitualProduct[]
}

function RitualSkeleton() {
  return (
    <div className="min-h-screen bg-[var(--color-bg-page)] animate-pulse">
      <div className="h-72 bg-neutral-100" />
      <div className="container-nezal py-12 flex flex-col gap-6">
        <div className="h-6 w-48 bg-neutral-100 rounded" />
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-72 bg-neutral-100 rounded-2xl" />
          ))}
        </div>
      </div>
    </div>
  )
}

export default function RitualPage() {
  const params = useParams()
  const slug = params.slug as string

  const [ritual, setRitual] = useState<Ritual | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)

    const addItem = useCartStore((state) => state.addItem)
    const getTotalItems = useCartStore((state) => state.getTotalItems)
    const { toast } = useToast()
    const [showBulkOrderModal, setShowBulkOrderModal] = useState(false)
    const [addingRitual, setAddingRitual] = useState(false)

  // A size's own `discountPrice` is a legacy, per-size override. Most sales
  // (like a ritual product's 8% off) are set at the product level via
  // product.price / product.discountPrice and never get copied onto each
  // size row individually. So: trust the size's own discountPrice if it has
  // one, otherwise derive the product's sale percentage and apply it to
  // that size's price. Mirrors the same logic in components/product-card.tsx
  // so a product's sale shows up consistently everywhere it's added to cart.
  function sizeSalePrice(product: RitualProduct, size: { price: number; discountPrice?: number }) {
    if (size.discountPrice != null) return size.discountPrice
    if (product.discountPrice != null && product.discountPrice < product.price && product.price > 0) {
      const percentOff = (product.price - product.discountPrice) / product.price
      return Math.round(size.price * (1 - percentOff))
    }
    return undefined
  }

  function handleAddRitualToCart() {
  if (!ritual || ritual.products.length === 0) return

  // A size chosen in admin that is hidden or out of stock is left out; no
  // other size is ever added in its place
  const buyable = ritual.products.filter((p) => p.ritualSize?.available !== false)
  if (buyable.length === 0) return
  const incoming = buyable.length

  // Rituals are exempt from the site-wide 5-item cart cap. The cap exists
  // to route large single-product bulk orders to a phone call, but a
  // ritual is a curated bundle the user is choosing deliberately — capping
  // it would block the core "buy the whole set" flow this button exists
  // for. So we always add every product, no size limit.
  setAddingRitual(true)
  buyable.forEach((product) => {
    const chosen = product.ritualSize?.size
    if (chosen) {
      addItem({
        productId: product._id,
        name: product.name,
        price: chosen.price,
        discountPrice: chosen.discountPrice,
        image: product.image || "",
        quantity: 1,
        company: product.company,
        selectedSize: chosen,
        flashSale: product.ritualSize?.flashSale ?? undefined,
        ritual: { slug: ritual.slug, name: ritual.name },
      })
      return
    }

    // Packs and hidden sizes are never added from a ritual
    const buyableSizes = shopperSizes(product.sizes)
    const hasSizes = buyableSizes.length > 0
    const cheapestSize = hasSizes
      ? [...buyableSizes].sort((a, b) => {
          const effA = sizeSalePrice(product, a) ?? a.price
          const effB = sizeSalePrice(product, b) ?? b.price
          return effA - effB
        })[0]
      : undefined

    const resolvedDiscountPrice = hasSizes
      ? sizeSalePrice(product, cheapestSize!)
      : product.discountPrice

    addItem({
      productId: product._id,
      name: product.name,
      price: hasSizes ? cheapestSize!.price : product.price,
      discountPrice: resolvedDiscountPrice,
      image: product.image || "",
      quantity: 1,
      company: product.company,
      selectedSize: hasSizes
        ? ({ ...cheapestSize, discountPrice: resolvedDiscountPrice } as any)
        : undefined,
      ritual: { slug: ritual.slug, name: ritual.name },
    })
  })

  setAddingRitual(false)
  toast({
    title: "Ritual added to cart",
    description:
      incoming === ritual.products.length
        ? `All ${incoming} products from ${ritual.name} were added.`
        : `${incoming} of ${ritual.products.length} products from ${ritual.name} were added. The rest are unavailable.`,
  })
}

  useEffect(() => {
    if (!slug) return
    async function load() {
      setLoading(true)
      try {
        const res = await fetch(`/api/rituals/${slug}`)
        if (!res.ok) throw new Error("Failed")
        const data = await res.json()
        setRitual(data.ritual)
      } catch {
        setNotFound(true)
      } finally {
        setLoading(false)
      }
    }
    load()
  }, [slug])

  if (loading) return <RitualSkeleton />

  if (notFound || !ritual) {
    return (
      <main className="min-h-screen bg-[var(--color-bg-page)] flex flex-col items-center justify-center gap-4 py-20">
        <Sparkles size={40} className="text-[var(--color-brand-primary)]/30" />
        <p className="text-[var(--color-text-muted)] text-lg">This ritual could not be found.</p>
        <Link href="/" className="text-[var(--color-brand-primary)] font-semibold hover:underline">
          Back to home →
        </Link>
      </main>
    )
  }

  const unavailable = ritual.products.filter((p) => p.ritualSize?.available === false)
  const buyableCount = ritual.products.length - unavailable.length
  const sortedSteps = [...ritual.steps].sort((a, b) => a.stepNumber - b.stepNumber)

  return (
    <main className="min-h-screen bg-[var(--color-bg-page)]">

      {/* ── Hero ── */}
      <section style={{ backgroundColor: ritual.color || "#F3F5EF" }} className="border-b border-[var(--color-border)]">
        <div className="container-nezal py-12 md:py-16">
          <nav className="flex items-center gap-2 text-sm text-[var(--color-text-muted)] mb-6">
            <Link href="/" className="hover:text-[var(--color-brand-primary)] flex items-center gap-1">
              <Home size={13} /> Home
            </Link>
            <ChevronRight size={13} />
            <span className="text-[var(--color-text-heading)] font-medium">Rituals</span>
            <ChevronRight size={13} />
            <span className="text-[var(--color-text-heading)] font-medium">{ritual.name}</span>
          </nav>

          <div className="grid md:grid-cols-2 gap-8 items-center">
            <div className="flex flex-col gap-4">
              <span className="inline-flex items-center gap-2 self-start px-3 py-1 rounded-full bg-[var(--color-brand-primary)]/10 text-[var(--color-brand-primary)] text-sm font-medium">
                <Sparkles size={13} /> Ritual
              </span>
              <h1 className="text-3xl md:text-5xl font-extrabold text-[var(--color-text-heading)] leading-tight">
                {ritual.name}
              </h1>
              {ritual.tagline && (
                <p className="text-lg text-[var(--color-text-muted)] leading-relaxed">{ritual.tagline}</p>
              )}
              {ritual.description && (
                <p className="text-sm text-[var(--color-text-body)] leading-relaxed max-w-xl">{ritual.description}</p>
              )}

              {ritual.idealFor?.length > 0 && (
                <div className="flex flex-col gap-2 pt-2">
                  <p className="text-xs font-bold uppercase tracking-widest text-[var(--color-text-muted)]">
                    Ideal For
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {ritual.idealFor.map((item) => (
                      <span
                        key={item}
                        className="px-3 py-1 rounded-full bg-white/70 border border-[var(--color-border)] text-xs font-medium text-[var(--color-text-heading)]"
                      >
                        {item}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {ritual.heroImage && (
              <div className="relative aspect-square md:aspect-[4/3] rounded-2xl overflow-hidden">
                <Image src={ritual.heroImage} alt={ritual.name} fill className="object-cover" />
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ── Routine Steps ── */}
      {sortedSteps.length > 0 && (
        <section className="bg-white border-b border-[var(--color-border)]">
          <div className="container-nezal py-12">
            <h2 className="text-xl font-bold text-[var(--color-text-heading)] mb-8">
              Your Routine, Step by Step
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
              {sortedSteps.map((step) => (
                <div key={step.stepNumber} className="flex flex-col gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-brand-primary)] text-white font-bold text-sm">
                      {step.stepNumber}
                    </div>
                    <h3 className="font-bold text-[var(--color-text-heading)]">{step.title}</h3>
                  </div>
                  {step.description && (
                    <p className="text-sm text-[var(--color-text-muted)] leading-relaxed pl-12">
                      {step.description}
                    </p>
                  )}
                  {step.productId && (
                    <Link
                      href={`/shop/${(step.productId as any).company?.slug || "shop"}/product/${step.productId._id}`}
                      className="pl-12 inline-flex items-center gap-2 text-xs font-semibold text-[var(--color-brand-primary)] hover:underline"
                    >
                      View product →
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

{/* ── Curated Products ── */}
<section className="container-nezal py-12">
  <h2 className="text-xl font-bold text-[var(--color-text-heading)] mb-6">
    Shop The {ritual.name}
  </h2>

  {ritual.products.length === 0 ? (
    <div className="flex flex-col items-center justify-center py-16 gap-4">
      <p className="text-[var(--color-text-muted)]">No products added to this ritual yet.</p>
      <Link href="/shop" className="text-[var(--color-brand-primary)] font-semibold hover:underline">
        Browse all products →
      </Link>
    </div>
  ) : (
    <>
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-5">
        {ritual.products.map((product) => (
          <RitualProductCard
            key={product._id}
            id={product._id}
            name={product.name}
            price={product.price}
            discountPrice={product.discountPrice}
            image={product.ritualImage || product.image}
            ritualSize={product.ritualSize}
            company={product.company}
            hasMultipleSizes={!!product.sizes?.length}
            sizes={product.sizes as any}
            stock={product.stock}
            productTag={product.productTag}
            productTagText={product.productTagText}
            productTagStyle={product.productTagStyle}
          />
        ))}
      </div>

      {/* Single CTA for the whole ritual, placed after the products so
          the user sees what they're getting before committing. */}
      <div className="flex justify-center mt-10">
  <button
    onClick={handleAddRitualToCart}
    disabled={addingRitual || buyableCount === 0}
    className="ritual-cta inline-flex items-center justify-center gap-2.5 px-9 py-4 rounded-2xl font-bold text-base text-white transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed"
  >
    <ShoppingBag className="h-5 w-5" />
    Add Ritual to Cart
    <span className="inline-flex items-center justify-center min-w-[24px] h-6 px-1.5 rounded-full bg-white/25 text-xs font-extrabold">
      {buyableCount}
    </span>
  </button>
</div>
      {unavailable.length > 0 && (
        <p className="mt-4 text-center text-sm text-[var(--color-text-muted)]" data-ritual-unavailable>
          {`${unavailable.map((p) => p.name).join(", ")} ${unavailable.length === 1 ? "is" : "are"} unavailable right now and won’t be added.`}
        </p>
      )}
    </>
  )}
</section>

      <Dialog open={showBulkOrderModal} onOpenChange={setShowBulkOrderModal}>
  <DialogContent className="sm:max-w-[420px] rounded-2xl">
    <DialogHeader>
      <DialogTitle>This ritual is a bulk order</DialogTitle>
      <DialogDescription>
        Adding every product in this ritual would put you over the {BULK_ORDER_LIMIT}-item cart
        limit. For bulk orders, please contact our team directly.
      </DialogDescription>
    </DialogHeader>
    <div className="space-y-2 py-2">
      <a
        href="tel:+917710076400"
        className="flex items-center gap-3 p-3 border border-border rounded-xl hover:bg-muted transition-colors"
      >
        <Phone className="w-4 h-4 text-primary" />
        <span className="text-primary font-semibold">+91 7710076400</span>
      </a>
    </div>
  </DialogContent>
</Dialog>


<style jsx>{`
  @keyframes ritual-cta-glow {
    0%, 100% {
      box-shadow: 0 0 0 0 rgba(30, 58, 40, 0.4), 0 8px 24px rgba(30, 58, 40, 0.35);
    }
    50% {
      box-shadow: 0 0 0 10px rgba(30, 58, 40, 0), 0 8px 24px rgba(30, 58, 40, 0.35);
    }
  }
  @keyframes ritual-cta-shimmer {
    0% { transform: translateX(-150%) skewX(-20deg); }
    100% { transform: translateX(250%) skewX(-20deg); }
  }
  @keyframes ritual-cta-gradient {
    0% { background-position: 0% 50%; }
    50% { background-position: 100% 50%; }
    100% { background-position: 0% 50%; }
  }
  .ritual-cta {
    position: relative;
    overflow: hidden;
    background: linear-gradient(270deg, #1e3a28, #2f5c3d, #3f7a52, #2f5c3d, #1e3a28);
    background-size: 400% 400%;
    animation: ritual-cta-gradient 6s ease infinite, ritual-cta-glow 2.5s ease-in-out infinite;
  }
  .ritual-cta:hover {
    animation-play-state: paused;
    transform: translateY(-3px) scale(1.04);
  }
  .ritual-cta::before {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    width: 40%;
    height: 100%;
    background: linear-gradient(120deg, transparent, rgba(255,255,255,0.35), transparent);
    animation: ritual-cta-shimmer 3s ease-in-out infinite;
  }
`}</style>
    </main>
  )
}