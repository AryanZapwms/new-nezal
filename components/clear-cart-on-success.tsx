"use client"

import { useEffect } from "react"
import { useCartStore } from "@/lib/store/cart-store"
import { useCheckoutStore } from "@/lib/store/checkout-store"

// Only rendered once the page has a server-verified, confirmed order. By then
// the server cart is converted, and components/cart-hydrator.tsx takes the
// ordered items out of the browser's cart: only those, and only if this cart is
// the one that was ordered, so refreshing or reopening the page can't empty a
// newer cart. (A Shop Now checkout returns to /checkout/success/buy-now
// instead, which renders clear-buy-now-on-success.tsx and leaves the cart
// alone.) Rendered from a Server Component page, which is why this one small
// piece needs "use client".
export function ClearCartOnSuccess() {
  const clearPendingOrder = useCheckoutStore((state) => state.clearPendingOrder)

  useEffect(() => {
    // A cart saved before carts had ids (cartRef) can't be recognised as ordered
    if (!useCartStore.getState().cartRef) useCartStore.getState().clearCart()
    clearPendingOrder()
  }, [])

  return null
}
