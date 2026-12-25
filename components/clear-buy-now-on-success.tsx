"use client"

import { useEffect } from "react"
import { useBuyNowStore } from "@/lib/store/buy-now-store"
import { useCheckoutStore } from "@/lib/store/checkout-store"

// The Shop Now version of components/clear-cart-on-success.tsx, rendered by
// /checkout/success/buy-now once the order is confirmed: forgets this tab's
// Shop Now item, and never touches the saved cart.
export function ClearBuyNowOnSuccess() {
  const clearBuyNow = useBuyNowStore((state) => state.clear)
  const clearPendingOrder = useCheckoutStore((state) => state.clearPendingOrder)

  useEffect(() => {
    clearBuyNow()
    clearPendingOrder()
  }, [])

  return null
}
