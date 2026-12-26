// components/order-summary-totals.tsx
//
// The money rows under the items on the order success pages
// (app/order-success/[id] and app/checkout/success): items, discount,
// delivery and COD charge, then the order's saved total. Display only: every
// amount is read from the saved order and the total is never recalculated.
// If the rows above don't add up to the saved total (an older or adjusted
// order), the difference is shown as its own row, so the summary still adds up.
//
// No hooks: used by a server and a client component.

interface OrderSummaryTotalsProps {
  items: { price?: number | null; quantity?: number | null }[]
  discountAmount?: number | null
  couponCode?: string | null
  shippingAmount?: number | null
  codCharge?: number | null
  totalAmount?: number | null
  totalLabel: string
}

const amount = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

const roundPaise = (value: number) => Math.round(value * 100) / 100

/** ₹1,937 for whole rupees, ₹1,936.50 otherwise. */
export function formatRupees(value: number): string {
  const whole = Number.isInteger(roundPaise(value))
  return `₹${Math.abs(value).toLocaleString("en-IN", {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })}`
}

export function OrderSummaryTotals({
  items,
  discountAmount,
  couponCode,
  shippingAmount,
  codCharge,
  totalAmount,
  totalLabel,
}: OrderSummaryTotalsProps) {
  const itemsTotal = roundPaise(items.reduce((sum, item) => sum + amount(item.price) * (amount(item.quantity) || 1), 0))
  const discount = roundPaise(amount(discountAmount))
  const delivery = roundPaise(amount(shippingAmount))
  const cod = roundPaise(amount(codCharge))
  const total = roundPaise(amount(totalAmount))
  const adjustment = roundPaise(total - (itemsTotal - discount + delivery + cod))

  const rows: { key: string; label: string; value: string; tone?: "saving" }[] = [
    { key: "items", label: "Items", value: formatRupees(itemsTotal) },
  ]
  if (discount > 0) {
    rows.push({
      key: "discount",
      label: couponCode ? `Discount (${couponCode})` : "Discount",
      value: `-${formatRupees(discount)}`,
      tone: "saving",
    })
  }
  rows.push({ key: "delivery", label: "Delivery", value: delivery > 0 ? formatRupees(delivery) : "Free" })
  if (cod > 0) rows.push({ key: "cod", label: "COD charge", value: formatRupees(cod) })
  if (adjustment !== 0) {
    rows.push({
      key: "adjustment",
      label: "Other adjustments",
      value: `${adjustment < 0 ? "-" : ""}${formatRupees(adjustment)}`,
      tone: adjustment < 0 ? "saving" : undefined,
    })
  }

  return (
    <dl className="pt-4 mt-4 border-t space-y-2" style={{ borderColor: "#e8f0e9" }} data-order-totals>
      {rows.map((row) => (
        <div key={row.key} className="flex items-center justify-between gap-4 text-sm" data-summary-row={row.key}>
          <dt className="min-w-0 break-words" style={{ color: "#6b7c70" }}>{row.label}</dt>
          <dd className="shrink-0 font-medium" style={{ color: row.tone === "saving" ? "#1e6636" : "#1e3a28" }}>
            {row.value}
          </dd>
        </div>
      ))}
      <div
        className="flex items-center justify-between gap-4 pt-3 border-t"
        style={{ borderColor: "#e8f0e9" }}
        data-summary-row="total"
      >
        <dt className="text-sm font-semibold" style={{ color: "#1e3a28" }}>{totalLabel}</dt>
        <dd className="text-lg font-bold" style={{ color: "#1e3a28" }}>{formatRupees(total)}</dd>
      </div>
    </dl>
  )
}
