// lib/store/buy-now-store.ts
//
// The one item "Shop Now" on the product page checks out, kept apart from
// the saved cart (lib/store/cart-store.ts), which Shop Now never changes.
// Used when Shiprocket checkout falls back to our own /checkout?buy-now=1,
// and to tell /order-success that an order was a Shop Now order, so it
// leaves the saved cart alone.
//
// Kept in sessionStorage: one Shop Now per browser tab, so two tabs never
// mix, and it survives a refresh or a round trip to a payment page.
// `items` holds zero or one item, shaped like the cart's items so the
// checkout page can read either.

import { create } from "zustand"
import { createJSONStorage, persist } from "zustand/middleware"
import { cloneCartItem, type CartItem } from "./cart-store"

interface BuyNowStore {
  items: CartItem[]
  // Set once our checkout has created the order for this item
  orderId: string | null
  // Replaces any earlier Shop Now item: only the latest choice is kept
  setItem: (item: CartItem) => void
  setOrderId: (orderId: string) => void
  clear: () => void
}

export const useBuyNowStore = create<BuyNowStore>()(
  persist(
    (set) => ({
      items: [],
      orderId: null,
      setItem: (item) => set({ items: [cloneCartItem(item)], orderId: null }),
      setOrderId: (orderId) => set({ orderId }),
      clear: () => set({ items: [], orderId: null }),
    }),
    {
      name: "buy-now",
      storage: createJSONStorage(() => sessionStorage),
      partialize: (state) => ({ items: state.items, orderId: state.orderId }),
    },
  ),
)
