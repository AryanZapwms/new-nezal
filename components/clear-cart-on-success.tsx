"use client"

import { useEffect } from "react"
import { useCartStore } from "@/lib/store/cart-store"
import { useCheckoutStore } from "@/lib/store/checkout-store"

// Only rendered once the page has a server-verified, confirmed order —
// app/checkout/success/page.tsx also converts the server-side cart mirror
// before rendering, so components/cart-hydrator.tsx can't restore it. A
// Shiprocket Custom Checkout of the cart (app/cart/page.tsx) is never
// cleared by the widget itself, since checkout happens entirely outside our
// own /checkout page. This client-side effect is what clears it. (A Shop Now
// checkout returns to /checkout/success/buy-now instead, which renders
// clear-buy-now-on-success.tsx and leaves the cart alone.) Rendered from a Server
// Component page, which is why this one small piece needs "use client".
export function ClearCartOnSuccess() {
  const clearCart = useCartStore((state) => state.clearCart)
  const clearPendingOrder = useCheckoutStore((state) => state.clearPendingOrder)

  useEffect(() => {
    clearCart()
    clearPendingOrder()
  }, [])

  return null
}
