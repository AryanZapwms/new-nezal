"use client"

// The pack cards under the size selector on the product page ("Pack of 1",
// then the size's visible packs), also used for the live preview in the
// admin product form. Options come from lib/product-packs.ts buildPackOptions.
// Three cards fit side by side at any width; more cards scroll sideways.

import { percentOffOf, type PackOption } from "@/lib/product-packs"

interface PackCardsProps<T> {
  options: PackOption<T>[]
  /** Position in sizes[] of the selected card */
  selectedIndex: number | null
  onSelect?: (option: PackOption<T>) => void
  className?: string
}

export function PackCards<T>({ options, selectedIndex, onSelect, className = "" }: PackCardsProps<T>) {
  // Labels can wrap to two lines and grow upwards from the card's top edge,
  // so every card's content starts at the same height. The extra top space
  // keeps a two-line label inside the scrolling row.
  const hasLabel = options.some((option) => option.label)
  return (
    <div
      role="radiogroup"
      aria-label="Choose a pack"
      data-pack-cards
      className={`-mx-1 flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-1 ${hasLabel ? "pt-6" : "pt-3"} [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${className}`}
    >
      {options.map((option) => {
        const selected = option.index === selectedIndex
        const pct = percentOffOf(option.fullPrice, option.finalPrice)
        const saving = option.fullPrice - option.finalPrice
        return (
          <button
            key={option.index}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={option.outOfStock}
            data-pack-card={option.name}
            onClick={() => !option.outOfStock && onSelect?.(option)}
            className="relative flex shrink-0 basis-[calc((100%-1rem)/3)] snap-start flex-col items-start rounded-xl border-2 px-2 pb-2 pt-3 text-left transition-colors duration-150"
            style={{
              backgroundColor: selected ? "#f0f7f0" : "#ffffff",
              borderColor: selected ? "#1e3a28" : "#c8dac9",
              opacity: option.outOfStock ? 0.55 : 1,
              cursor: option.outOfStock ? "not-allowed" : "pointer",
            }}
          >
            {option.label && (
              <span
                data-pack-label
                className="absolute bottom-[calc(100%-0.625rem)] left-1.5 max-w-[calc(100%-0.75rem)] rounded-[10px] px-2 py-0.5 text-[10px] font-bold leading-tight text-white [overflow-wrap:anywhere]"
                style={{ backgroundColor: "#1e3a28" }}
              >
                {option.label}
              </span>
            )}
            <span className="text-xs font-semibold leading-tight" style={{ color: "#1e3a28" }}>
              {option.name}
            </span>
            {pct > 0 && (
              <span className="mt-1 text-[11px] font-bold leading-none" style={{ color: "#b91c1c" }}>
                {pct}% off
              </span>
            )}
            <span className="mt-1 flex flex-wrap items-baseline gap-x-1">
              <span className="text-base font-extrabold leading-tight" style={{ color: "#1e3a28" }}>
                ₹{option.finalPrice}
              </span>
              {saving > 0 && (
                <span className="text-[11px] line-through" style={{ color: "#6b7c70" }}>
                  ₹{option.fullPrice}
                </span>
              )}
            </span>
            {saving > 0 && (
              <span className="mt-0.5 text-[11px] font-semibold leading-tight" style={{ color: "#166534" }}>
                Save ₹{saving}
              </span>
            )}
            {option.offer && (
              <span className="mt-1 text-[10px] leading-snug" style={{ color: "#4b5b50" }}>
                {option.offer}
              </span>
            )}
            {option.outOfStock && (
              <span className="mt-1 text-[10px] font-semibold" style={{ color: "#6b7c70" }}>
                Out of stock
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
