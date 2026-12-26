// app/checkout/success/page.tsx
//
// Where Shiprocket returns a customer after a cart checkout. A confirmed
// order converts and clears the saved cart. See ./checkout-success.tsx.
import { renderCheckoutSuccess, type CheckoutSuccessSearchParams } from "./checkout-success"

export const dynamic = "force-dynamic"

export default async function CheckoutSuccessPage({ searchParams }: { searchParams: CheckoutSuccessSearchParams }) {
  return renderCheckoutSuccess(searchParams, { buyNow: false })
}
