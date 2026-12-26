// components/product-card.tsx
"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BULK_ORDER_LIMIT } from "@/lib/config";

import { useCartStore } from "@/lib/store/cart-store";
import { useToast } from "@/hooks/use-toast";
import { WishlistButton } from "@/components/wishlist-button";
import { ProductTagLabel } from "@/components/product-tag-label";
import { resolveProductTag } from "@/lib/product-tags";
import { shopperSizes } from "@/lib/product-packs";
import { flashSalePrice } from "@/lib/pricing";

import {
  Phone,
  Zap,
  Star,
  StarHalf,
  Flame,
  Sparkles,
  Leaf,
  Hand,
  Droplet,
  ShoppingCart,
  AlertCircle,
  XCircle,
} from "lucide-react";

/* ───────────────────────────────────── */

interface Size {
  size: string;
  unit: "ml" | "l" | "g" | "kg";
  quantity: number;
  price: number;
  discountPrice?: number;
  stock: number;
  sku?: string;
}

interface FlashSaleInfo {
  saleId: string;
  saleName: string;
  discountPercent: number;
  endsAt: string;
}

type ProductBadge =
  | "bestseller"
  | "new"
  | "organic"
  | "handmade"
  | "vegan"
  | "sulfate-free";

interface ProductCardProps {
  id: string;
  name: string;
  price: number;
  discountPrice?: number;
  salePercentage?: number | null;
  image?: string;
  company: {
    name: string;
    slug: string;
  };
  size?: "sm" | "md";
  /** @deprecated no longer read — the card derives this from sizes.length itself */
  hasMultipleSizes?: boolean;
  sizes?: Size[];
  stock?: number;
  // Present whenever the product is currently part of an active flash sale.
  // Comes straight through from the product API responses — see lib/flashSale.ts
  flashSale?: FlashSaleInfo | null;
  // Admin-set flag on the product itself — "Automatic" product tags show
  // "Bestseller" for it (lib/product-tags.ts).
  isBestSeller?: boolean;
  // Product tag chosen in the admin form; absent = Automatic
  productTag?: string;
  productTagText?: string;
  productTagStyle?: string;

  // ── New optional fields — all gracefully hidden if not provided ──
  badges?: ProductBadge[];
  shortDescription?: string;
  rating?: number;
  reviewCount?: number;
  /** Static weight/size label for single-size products, e.g. "100g", "Pack of 3" */
  weightLabel?: string;
  /** Top 2-3 key ingredients to surface on the card, e.g. ["Apricot oil", "Shea butter"] */
  ingredients?: string[];
}

/* ───────────────────────────────────── */

const BADGE_CONFIG: Record<ProductBadge, { label: string; icon: typeof Flame; bg: string; color: string }> = {
  bestseller: { label: "Bestseller", icon: Flame, bg: "#fef3c7", color: "#b45309" },
  new: { label: "New", icon: Sparkles, bg: "#e0f0e4", color: "#1e6636" },
  organic: { label: "Organic", icon: Leaf, bg: "#e0f0e4", color: "#1e6636" },
  handmade: { label: "Handmade", icon: Hand, bg: "#fdeee0", color: "#9a4a1c" },
  vegan: { label: "Vegan", icon: Leaf, bg: "#e6f4ea", color: "#1e6636" },
  "sulfate-free": { label: "Sulfate Free", icon: Droplet, bg: "#e6f0fa", color: "#1d5a8c" },
};

const MAX_VISIBLE_INGREDIENTS = 2;

// A product's `size` field sometimes already includes the unit (e.g. "250ml"),
// sometimes doesn't (e.g. "250" with unit "ml" separately). Avoid "250mlml".
function formatSize(s: Size): string {
  return s.size.toLowerCase().includes(s.unit.toLowerCase()) ? s.size : `${s.size}${s.unit}`;
}

// Renders a 5-star row for any 0-5 rating, including halves (e.g. 4.6 -> 4 full + 1 half).
function StarRating({ rating }: { rating: number }) {
  const clamped = Math.max(0, Math.min(5, rating));
  const full = Math.floor(clamped);
  const hasHalf = clamped - full >= 0.25 && clamped - full < 0.75;
  const roundedUp = clamped - full >= 0.75;
  const totalFull = full + (roundedUp ? 1 : 0);

  return (
    <div className="flex items-center" aria-hidden="true">
      {Array.from({ length: 5 }).map((_, i) => {
        if (i < totalFull) {
          return <Star key={i} className="h-3 w-3 fill-amber-400 text-amber-400" />;
        }
        if (i === totalFull && hasHalf) {
          return <StarHalf key={i} className="h-3 w-3 fill-amber-400 text-amber-400" />;
        }
        return <Star key={i} className="h-3 w-3 text-neutral-200" />;
      })}
    </div>
  );
}

export default function ProductCard({
  id,
  name,
  price,
  discountPrice,
  salePercentage = null,
  image,
  company,
  sizes: rawSizes = [],
  stock = 0,
  flashSale = null,
  isBestSeller = false,
  productTag,
  productTagText,
  productTagStyle,
  badges = [],
  shortDescription,
  rating,
  reviewCount,
  weightLabel,
  ingredients = [],
}: ProductCardProps) {
  const router = useRouter();
  const { toast } = useToast();

  const addItem = useCartStore((state) => state.addItem);
  const getTotalItems = useCartStore((state) => state.getTotalItems);

  const [selectedSize, setSelectedSize] = useState<Size | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [showBulkOrderModal, setShowBulkOrderModal] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);

  // ── Defensive de-dupe — protects the UI even if the source data has
  //    genuine duplicate size entries (e.g. "500ml" saved twice in admin) ──
  //    Packs and hidden sizes are never offered on a card (lib/product-packs.ts).
  const sizes = useMemo(() => {
    const seen = new Set<string>();
    return shopperSizes(rawSizes).filter((s) => {
      const key = `${s.size}-${s.unit}-${s.quantity}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [rawSizes]);

  // ── Derive size behavior from the actual (de-duped) data ──
  const showSizeSelector = sizes.length > 1;
  const singleSize = sizes.length === 1 ? sizes[0] : null;

  // Auto-select the only available size so pricing/stock/cart-add all work
  // without requiring the user to interact with anything.
  useEffect(() => {
    if (singleSize && !selectedSize) {
      setSelectedSize(singleSize);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [singleSize?.sku, singleSize?.size, singleSize?.quantity]);

  // A size switch can change the available stock — reset the picked quantity
  // rather than silently carrying over a value that may now exceed it.
  useEffect(() => {
    setQuantity(1);
  }, [selectedSize?.sku, selectedSize?.size, selectedSize?.quantity]);

  // ── Pricing — based on real size data whenever sizes exist at all ──
  //
  // `discountPrice` already reflects whichever sale (flash, direct, or
  // collection) is currently in effect on the product's base `price` — see
  // lib/flashSale.ts and lib/sale.ts. Sizes carry their own (legacy,
  // per-size) discountPrice independently, so a product-level sale would
  // otherwise never show up for a sized product. Deriving the sale's
  // percentage-off here and applying it to each size's own price (unless a
  // size already has a more specific manual discount) makes the sale
  // actually apply to every variant, not just size-less products.
  // A flash sale replaces a size's own discountPrice while it runs, as on the
  // product page and at checkout (lib/pricing.ts).
  const percentOff =
    salePercentage != null && salePercentage > 0
      ? salePercentage / 100
      : discountPrice != null && discountPrice < price && price > 0
        ? (price - discountPrice) / price
        : 0;

  const sizeSalePrice = (s: Size) =>
    flashSale
      ? flashSalePrice(s.price, flashSale)
      : s.discountPrice ?? (percentOff > 0 ? Math.round(s.price * (1 - percentOff)) : undefined);

  const cheapestSize =
    sizes.length > 0
      ? sizes.reduce((min, s) => {
          const eff = sizeSalePrice(s) ?? s.price;
          const minEff = sizeSalePrice(min) ?? min.price;
          return eff < minEff ? s : min;
        }, sizes[0])
      : null;

  const activeSize = selectedSize ?? cheapestSize;

  const originalPrice = activeSize ? activeSize.price : price;
  const effectivePrice = activeSize
    ? sizeSalePrice(activeSize) ?? activeSize.price
    : discountPrice ?? price;
  const hasDiscount = effectivePrice < originalPrice;

  const discount = hasDiscount
    ? salePercentage != null && salePercentage > 0
      ? Math.round(salePercentage)
      : Math.round(((originalPrice - effectivePrice) / originalPrice) * 100)
    : 0;

  const savedAmount = hasDiscount ? Math.round(originalPrice - effectivePrice) : 0;

  // ── Stock ──
  const effectiveStock =
    sizes.length > 0
      ? selectedSize
        ? selectedSize.stock
        : Math.max(0, ...sizes.map((s) => s.stock))
      : stock;

  const isOutOfStock = sizes.length > 0 ? sizes.every((s) => s.stock < 1) : stock < 1;

  const isLowStock = !isOutOfStock && effectiveStock > 0 && effectiveStock <= 5;

  // Below 640px the plain "In Stock" line is hidden to keep the card short. If
  // picking a size could turn it into "Only N left", keep its space (invisible)
  // so that pick doesn't make the card taller and shift the card beside it.
  const showsPlainInStock = !isOutOfStock && !isLowStock;
  const lowStockSizeExists = sizes.some((s) => s.stock > 0 && s.stock <= 5);
  const stockLineDisplay = !showsPlainInStock
    ? "flex"
    : lowStockSizeExists
      ? "flex invisible sm:visible"
      : "hidden sm:flex";

  const visibleBadges = badges.slice(0, 2);

  // During a flash sale the card shows the Flash Sale ribbon; an Automatic tag
  // stays hidden then, as the Best Seller ribbon did. A chosen tag still shows.
  const resolvedTag = resolveProductTag({ productTag, productTagText, productTagStyle, isBestSeller });
  const tag = resolvedTag && !(flashSale && resolvedTag.automatic) ? resolvedTag : null;

  const visibleIngredients = ingredients.slice(0, MAX_VISIBLE_INGREDIENTS);
  const extraIngredientCount = Math.max(0, ingredients.length - MAX_VISIBLE_INGREDIENTS);

  const hasRating = typeof rating === "number" && rating > 0;

  // Add to Cart only appears once we actually have something to add:
  // immediately for no-size / single-size products, only after a pick
  // for multi-size products.
  const canAddToCart = sizes.length === 0 || !!selectedSize;

  function handleViewDetails(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    router.push(`/shop/${company.slug}/product/${id}`);
  }

  function handleSelectSize(e: React.MouseEvent<HTMLButtonElement>, s: Size) {
    e.preventDefault();
    e.stopPropagation();
    if (s.stock < 1) return;
    setSelectedSize(s);
  }

  function handleDecrementQuantity(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    setQuantity((q) => Math.max(1, q - 1));
  }

  function handleIncrementQuantity(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    setQuantity((q) => Math.min(effectiveStock || 1, q + 1));
  }

  function handleAddToCart(e: React.MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();

    const totalItems = getTotalItems();

    if (totalItems + quantity > BULK_ORDER_LIMIT) {
      setShowBulkOrderModal(true);
      return;
    }

    if (sizes.length > 0) {
      if (!selectedSize) {
        toast({
          title: "Size required",
          description: "Please select a size.",
          variant: "destructive",
        });
        return;
      }

      const selectedSizeSalePrice = sizeSalePrice(selectedSize);
      addItem({
        productId: id,
        name,
        price: selectedSize.price,
        discountPrice: selectedSizeSalePrice,
        image,
        quantity,
        company,
        selectedSize: { ...selectedSize, discountPrice: selectedSizeSalePrice },
        flashSale,
      });

      toast({ title: "Added to cart", description: `${quantity} × ${name} added.` });
      setQuantity(1);
      return;
    }

    addItem({
      productId: id,
      name,
      price,
      discountPrice,
      image,
      quantity,
      company,
      flashSale,
    });

    toast({ title: "Added to cart", description: `${quantity} × ${name} added.` });
    setQuantity(1);
  }

  return (
    <>
      <article
        className="group relative flex h-full cursor-pointer flex-col overflow-hidden rounded-2xl border bg-white sm:rounded-[1.75rem] transition-all duration-300 ease-out hover:-translate-y-1.5 hover:shadow-[0_20px_40px_-15px_rgba(30,58,40,0.25)]"
        style={{ borderColor: "var(--color-border)" }}
        onClick={() => router.push(`/shop/${company.slug}/product/${id}`)}
      >
        {/* ── IMAGE ── */}
        <div
          className="relative overflow-hidden bg-[var(--color-bg-cream)]"
          style={{ aspectRatio: "1 / 1" }}
        >
          {/* FLASH SALE RIBBON — top-left */}
          {flashSale && (
            <div className="absolute -left-10 top-4 z-20 w-36 -rotate-45 overflow-hidden">
              <div
                className="flex items-center justify-center gap-1 py-1 text-[10px] font-bold uppercase tracking-wider text-white shadow-md"
                style={{ backgroundColor: "#E4432B" }}
              >
                <Zap className="h-3 w-3 fill-current" />
                Flash Sale
              </div>
            </div>
          )}

          {/* PRODUCT TAG, then QUALITY / STATUS BADGES (max 2) — top-left, stacked.
              The column stops short of the wishlist heart top-right (32px wide
              below 640px, 48px from sm: up), so a long tag wraps instead of
              covering it. Below the Flash Sale ribbon when there is one. */}
          {(tag || visibleBadges.length > 0) && (
            <div
              className={`pointer-events-none absolute left-2 z-20 flex max-w-[calc(100%-3.5rem)] flex-col items-start gap-1.5 sm:left-2.5 sm:max-w-[calc(100%-4.625rem)] ${
                flashSale ? "top-[68px]" : "top-2 sm:top-3"
              }`}
              data-card-top-left
            >
              <ProductTagLabel tag={tag} size="card" wrap />
              {visibleBadges.map((badge) => {
                const cfg = BADGE_CONFIG[badge];
                const Icon = cfg.icon;
                return (
                  <span
                    key={badge}
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold shadow-sm ring-1 ring-black/[0.03] backdrop-blur-sm"
                    style={{ backgroundColor: cfg.bg, color: cfg.color }}
                  >
                    <Icon className="h-2.5 w-2.5" />
                    {cfg.label}
                  </span>
                );
              })}
            </div>
          )}

          {/* WISHLIST — top-right; 32px below 640px, 48px from sm: up */}
          <div
            className="absolute right-2 top-2 z-20 rounded-full bg-white/85 p-1 shadow-sm backdrop-blur-md transition-all duration-200 hover:scale-110 hover:bg-white sm:right-3 sm:top-3 sm:p-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <WishlistButton productId={id} compactOnMobile />
          </div>

          {image && !imgError ? (
            <Image
              src={image}
              alt={name}
              fill
              className="object-cover transition-transform duration-500 ease-out group-hover:scale-[1.06]"
              sizes="(max-width:768px) 50vw, 25vw"
              onLoad={() => setImgLoaded(true)}
              onError={() => {
                setImgError(true);
                setImgLoaded(true);
              }}
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <div className="relative h-16 w-16 opacity-70">
                <Image src="/nezallogo.png" alt="Logo" fill className="object-contain" />
              </div>
            </div>
          )}

          {!imgLoaded && image && !imgError && (
            <div className="absolute inset-0 z-10 animate-pulse bg-gradient-to-br from-neutral-100 to-neutral-200" />
          )}

          {/* Soft scrim so a discount tag stays legible over any photo */}
          {hasDiscount && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[5] h-16 bg-gradient-to-t from-black/25 to-transparent" />
          )}

          {/* DISCOUNT TAG — bottom-left, over the image */}
          {hasDiscount && (
            <div className="absolute bottom-2 left-2 z-20 sm:bottom-2.5 sm:left-2.5">
              <span className="inline-flex items-center rounded-lg bg-rose-600 px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide text-white shadow-md sm:px-2 sm:py-1 sm:text-[11px]">
                {discount}% OFF
              </span>
            </div>
          )}
        </div>

        {/* ── CONTENT ── */}
        <div className="flex flex-1 flex-col gap-1.5 p-2.5 sm:gap-2 sm:p-4">
          {/* Title — fixed height regardless of length */}
          <h3 className="line-clamp-2 min-h-[34px] text-[13px] font-semibold leading-snug tracking-[-0.01em] text-[var(--color-text-heading)] transition-colors group-hover:text-[var(--color-brand-primary)] sm:text-[15px]">
            {name}
          </h3>

          {/* Short description */}
          {shortDescription && (
            <p className="line-clamp-1 text-[11px] text-neutral-500 sm:text-xs">
              {shortDescription}
            </p>
          )}

          {/* Rating — shown whenever a rating exists, review count is optional context */}
          {hasRating && (
            <div className="flex items-center gap-1.5">
              <StarRating rating={rating!} />
              <span className="text-[11px] font-semibold text-[var(--color-text-heading)] sm:text-xs">
                {rating!.toFixed(1)}
              </span>
              {!!reviewCount && (
                <span className="text-[11px] text-neutral-400 sm:text-xs">
                  ({reviewCount})
                </span>
              )}
            </div>
          )}

          {/* Key ingredients — small pill chips, max 2 + overflow count */}
          {visibleIngredients.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {visibleIngredients.map((ing) => (
                <span
                  key={ing}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium sm:text-[11px]"
                  style={{ backgroundColor: "#e6f0e4", color: "#1e6636" }}
                >
                  <Leaf className="h-2.5 w-2.5" />
                  {ing}
                </span>
              ))}
              {extraIngredientCount > 0 && (
                <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-500 sm:text-[11px]">
                  +{extraIngredientCount}
                </span>
              )}
            </div>
          )}

          {/* Price — one line below 640px ("You save" is hidden there; the % OFF tag says it) */}
          <div className="flex flex-nowrap items-baseline gap-x-1.5 gap-y-0.5 pt-0.5 sm:flex-wrap sm:gap-x-2">
            <span className="text-base font-extrabold tracking-tight text-[var(--color-text-heading)] sm:text-xl">
              ₹{Math.round(effectivePrice).toLocaleString()}
            </span>
            {hasDiscount && (
              <span className="text-xs text-neutral-400 line-through sm:text-sm">
                ₹{Math.round(originalPrice).toLocaleString()}
              </span>
            )}
            {hasDiscount && savedAmount > 0 && (
              <span className="hidden text-[10px] font-semibold text-emerald-700 sm:inline sm:text-[11px]">
                You save ₹{savedAmount.toLocaleString()}
              </span>
            )}
          </div>

          {/* Stock status */}
          <div className={`${stockLineDisplay} items-center gap-1.5 text-[11px] font-medium sm:text-xs`}>
            {isOutOfStock ? (
              <>
                <XCircle className="h-3 w-3 text-red-500" />
                <span className="text-red-500">Out of Stock</span>
              </>
            ) : isLowStock ? (
              <>
                <AlertCircle className="h-3 w-3 text-amber-500" />
                <span className="text-amber-600">Only {effectiveStock} left</span>
              </>
            ) : (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <span className="text-neutral-400">In Stock</span>
              </>
            )}
          </div>

          {/* CTA — size selector sits directly above Add to Cart */}
          <div className="mt-auto flex flex-col gap-1.5 pt-2" onClick={(e) => e.stopPropagation()}>
            {/* Size / weight — pill buttons instead of a dropdown */}
            {showSizeSelector ? (
              <div className="flex flex-wrap gap-1 pb-0.5 sm:gap-1.5">
                {sizes.map((s, idx) => {
                  const isSelected =
                    selectedSize?.size === s.size &&
                    selectedSize?.unit === s.unit &&
                    selectedSize?.quantity === s.quantity;
                  const oos = s.stock < 1;
                  return (
                    <button
                      key={idx}
                      type="button"
                      disabled={oos}
                      onClick={(e) => handleSelectSize(e, s)}
                      className="whitespace-nowrap rounded-full border px-2 py-1 text-[10px] font-semibold transition-all duration-150 sm:whitespace-normal sm:px-3 sm:text-[11px] disabled:cursor-not-allowed disabled:opacity-40"
                      style={{
                        backgroundColor: isSelected ? "var(--color-brand-primary)" : "#83BF56",
                        color: "white",
                        textDecoration: oos ? "line-through" : "none",
                        boxShadow: isSelected ? "0 2px 8px -2px rgba(30,58,40,0.4)" : "none",
                      }}
                    >
                      {formatSize(s)}
                    </button>
                  );
                })}
              </div>
            ) : singleSize ? (
              // One line below 640px — some labels are long ("Rakhi Indulgence & Glow Gift Box")
              <span className="w-fit max-w-full truncate rounded-md bg-[var(--color-bg-cream)] px-2 py-0.5 text-[11px] font-medium text-neutral-600 sm:max-w-none sm:overflow-visible sm:whitespace-normal sm:text-xs">
                {formatSize(singleSize)}
              </span>
            ) : weightLabel ? (
              <span className="w-fit max-w-full truncate rounded-md bg-[var(--color-bg-cream)] px-2 py-0.5 text-[11px] font-medium text-neutral-600 sm:max-w-none sm:overflow-visible sm:whitespace-normal sm:text-xs">
                {weightLabel}
              </span>
            ) : null}

            {canAddToCart && !isOutOfStock && (
              <div className="flex items-center gap-1.5">
                {/* Quantity stepper — kept compact so the button beside it has room.
                    Hidden below 640px: there Add takes the full width and adds 1. */}
                <div className="hidden h-8 flex-shrink-0 items-center rounded-full border border-gray-300 sm:flex sm:h-11">
                  <button
                    type="button"
                    onClick={handleDecrementQuantity}
                    disabled={quantity <= 1}
                    aria-label="Decrease quantity"
                    className="flex h-full w-5 items-center justify-center text-sm font-bold text-[var(--color-text-heading)] transition-colors hover:text-[var(--color-brand-primary)] disabled:cursor-not-allowed disabled:opacity-30 sm:w-6 sm:text-base"
                  >
                    −
                  </button>
                  <span className="w-3.5 flex-shrink-0 text-center text-[11px] font-bold text-[var(--color-text-heading)] sm:w-4 sm:text-sm">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    onClick={handleIncrementQuantity}
                    disabled={quantity >= effectiveStock}
                    aria-label="Increase quantity"
                    className="flex h-full w-5 items-center justify-center text-sm font-bold text-[var(--color-text-heading)] transition-colors hover:text-[var(--color-brand-primary)] disabled:cursor-not-allowed disabled:opacity-30 sm:w-6 sm:text-base"
                  >
                    +
                  </button>
                </div>

                {/* Add to Cart — these cards run 4-up even on desktop, so there's
                    never enough width for the full phrase next to a stepper.
                    Short label + icon fits cleanly at every grid density. */}
                <button
                  type="button"
                  onClick={handleAddToCart}
                  aria-label="Add to Cart"
                  className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-full bg-[var(--color-brand-primary)] px-2 text-[11px] font-semibold text-white shadow-sm transition-all duration-200 hover:shadow-md hover:brightness-110 active:scale-[0.98] sm:h-11 sm:text-sm animate-in fade-in"
                >
                  <ShoppingCart className="h-3.5 w-3.5 flex-shrink-0" />
                  Add
                </button>
              </div>
            )}

            {/* Below 640px only: the Add button is there before a size is picked
                too (dimmed), so picking one doesn't make the card taller and push
                the card beside it. Tapping it asks for a size (handleAddToCart). */}
            {!canAddToCart && !isOutOfStock && (
              <button
                type="button"
                onClick={handleAddToCart}
                aria-label="Add to Cart"
                aria-disabled="true"
                className="flex h-8 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-full bg-[var(--color-brand-primary)] px-2 text-[11px] font-semibold text-white opacity-50 shadow-sm sm:hidden"
              >
                <ShoppingCart className="h-3.5 w-3.5 flex-shrink-0" />
                Add
              </button>
            )}

            {canAddToCart && isOutOfStock && (
              <button
                type="button"
                disabled
                className="flex h-8 items-center justify-center gap-1.5 rounded-full bg-[var(--color-brand-primary)] text-xs font-semibold text-white shadow-sm sm:h-11 sm:text-sm disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ShoppingCart className="h-3.5 w-3.5" />
                Out of Stock
              </button>
            )}

            <button
              type="button"
              onClick={handleViewDetails}
              className="h-7 text-center text-[11px] font-medium border-2 rounded-xl  text-neutral-400 underline-offset-2 transition-colors duration-200 hover:text-[var(--color-brand-primary)] hover:underline sm:h-8 sm:text-xs"
            >
              {canAddToCart ? (
                "View Details"
              ) : (
                <>
                  {/* the long text doesn't fit a ~155px card below 640px */}
                  <span className="sm:hidden">Select a size</span>
                  <span className="hidden sm:inline">Select a size to continue</span>
                </>
              )}
            </button>
          </div>
        </div>
      </article>

      {/* BULK ORDER MODAL */}
      <Dialog open={showBulkOrderModal} onOpenChange={setShowBulkOrderModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Bulk Order Enquiry</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <p className="text-sm text-neutral-600">
              You've reached the cart limit. Please contact us for bulk orders.
            </p>

            <div className="space-y-2">
              {["+91 7710076400"].map((num) => (
                <a
                  key={num}
                  href={`tel:${num.replace(/\s/g, "")}`}
                  className="flex items-center gap-3 rounded-xl border p-3"
                >
                  <Phone className="h-4 w-4" />
                  <span>{num}</span>
                </a>
              ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}