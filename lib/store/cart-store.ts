//  lib/store/cart-store.ts
import { create } from "zustand"
import { persist } from "zustand/middleware"
import { trackAddToCart } from "@/lib/facebook-pixel"
import { withoutLines, type CartLine } from "@/lib/cart-lines"
import {
  engageProduct,
  engageTrack,
  getEngageSignedInFirstName,
  type EngageProductDetails,
} from "@/lib/engage360"

export interface Size {
  size: string
  unit: "ml" | "l" | "g" | "kg"
  quantity: number
  price: number
  discountPrice?: number
  stock: number
  sku?: string
  weight?: number     // ← new
  length?: number      // ← new
  breadth?: number     // ← new
  height?: number       // ← new
}

export interface CartItem {
  productId: string
  name: string
  price: number
  discountPrice?: number
  image: string
  quantity: number
  company?: { name: string; slug: string }
  selectedSize?: Size
  flashSale?: {
    saleId: string
    saleName: string
    discountPercent: number
    endsAt: string
  } | null
  ritual?: { slug: string; name: string } | null
}

interface CartStore {
  items: CartItem[]
  // This cart's id, sent with every sync (lib/store/cart-sync.ts). An order
  // closes it, so a late sync can't bring the ordered items back; the cart
  // after that gets a new one.
  cartRef?: string
  // Changed since the server last confirmed a sync
  unsynced?: boolean
  // `details`: what Engage 360's addtocart sends beyond the cart item's own
  // fields, from callers that have them (the product page)
  addItem: (item: CartItem, details?: EngageProductDetails) => void
  removeItem: (productId: string, selectedSize?: Size) => void
  removeRitual: (ritualSlug: string) => void
  updateQuantity: (productId: string, quantity: number, selectedSize?: Size) => void
  clearCart: () => void
  // Takes a placed order's items out and starts a new cart with what's left
  removeOrdered: (ordered: CartLine[]) => void
  getTotalPrice: () => number
  getTotalItems: () => number
}

export function newCartRef(): string {
  // randomUUID() needs a secure context and a 2022+ browser
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
  return Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10).padEnd(8, "0")).join("-")
}

const isSameSize = (a?: Size, b?: Size) => {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.size === b.size &&
    a.unit === b.unit &&
    a.quantity === b.quantity &&
    (a.sku ? a.sku === b.sku : true)
  )
}

const cloneSize = (size?: Size) => {
  if (!size) return undefined
  const { size: label, unit, quantity, price, discountPrice, stock, sku } = size
  return { size: label, unit, quantity, price, discountPrice, stock, sku }
}

// The Meta AddToCart and Engage 360 addtocart events. addItem() sends them;
// the product page's Shop Now sends them too without adding to the cart.
export function trackAddToCartEvents(item: CartItem, details?: EngageProductDetails) {
  trackAddToCart(item.productId, item.name, item.discountPrice || item.price, item.quantity)
  engageTrack(
    "addtocart",
    engageProduct({
      productId: item.productId,
      name: item.name,
      price: item.discountPrice || item.price,
      fullPrice: item.price,
      image: item.image,
      companySlug: item.company?.slug,
      firstname: getEngageSignedInFirstName(),
      ...details,
    })
  )
}

// A copy of an item with only the size fields the cart keeps
export const cloneCartItem = (item: CartItem): CartItem => ({ ...item, selectedSize: cloneSize(item.selectedSize) })

const matchItem = (item: CartItem, productId: string, selectedSize?: Size) => {
  if (item.productId !== productId) return false
  return isSameSize(item.selectedSize, selectedSize)
}

export const useCartStore = create<CartStore>()(
  persist(
    (set, get) => ({
      items: [],

     addItem: (item: CartItem, details?: EngageProductDetails) => {
  set((state) => {
    const existingItem = state.items.find((i) => matchItem(i, item.productId, item.selectedSize))

    if (existingItem) {
      return {
        items: state.items.map((i) =>
          matchItem(i, item.productId, item.selectedSize)
            ? {
                ...i,
                quantity: i.quantity + item.quantity,
                price: item.price,
                discountPrice: item.discountPrice,
                flashSale: item.flashSale,
                ritual: item.ritual !== undefined ? item.ritual : i.ritual,
              }
            : i,
        ),
      }
    }

    return { items: [...state.items, { ...item, selectedSize: cloneSize(item.selectedSize) }] }
  })

  trackAddToCartEvents(item, details)
},

      removeItem: (productId: string, selectedSize?: Size) => {
        set((state) => ({
          items: state.items.filter((i) => !matchItem(i, productId, selectedSize)),
        }))
      },

      removeRitual: (ritualSlug: string) => {
  set((state) => ({
    items: state.items.filter((i) => i.ritual?.slug !== ritualSlug),
  }))
},

      updateQuantity: (productId: string, quantity: number, selectedSize?: Size) => {
        set((state) => ({
          items: state.items.map((i) =>
            matchItem(i, productId, selectedSize) ? { ...i, quantity } : i,
          ),
        }))
      },

      clearCart: () => {
        set({ items: [], cartRef: newCartRef() })
      },

      removeOrdered: (ordered: CartLine[]) => {
        set((state) => ({ items: withoutLines(state.items, ordered), cartRef: newCartRef() }))
      },

      getTotalPrice: () => {
        return get().items.reduce((total, item) => {
          const price = item.discountPrice || item.price
          return total + price * item.quantity
        }, 0)
      },

      getTotalItems: () => {
        return get().items.reduce((total, item) => total + item.quantity, 0)
      },
    }),
    {
      name: "cart-storage",
    },
  ),
)
