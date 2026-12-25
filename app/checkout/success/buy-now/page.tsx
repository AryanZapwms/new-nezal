// app/checkout/success/buy-now/page.tsx
//
// Where Shiprocket returns a customer after a Shop Now checkout (one item,
// from the product page). Shows the order exactly like /checkout/success,
// but never converts or clears the saved cart — even if this tab no longer
// has the Shop Now item. See ../checkout-success.tsx.
import { renderCheckoutSuccess, type CheckoutSuccessSearchParams } from "../checkout-success"

export const dynamic = "force-dynamic"

export default async function BuyNowCheckoutSuccessPage({ searchParams }: { searchParams: CheckoutSuccessSearchParams }) {
  return renderCheckoutSuccess(searchParams, { buyNow: true })
}
