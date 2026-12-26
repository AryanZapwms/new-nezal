// lib/store/cart-sync.ts
//
// Keeps the server-side Cart mirror (app/api/cart) up to date with the
// Zustand cart, without touching cart-store.ts's public API. Subscribes to
// the store externally so every existing addItem/removeItem/updateQuantity/
// clearCart/removeRitual call keeps working exactly as before, with sync
// happening as a side effect.
//
// This is fire-and-forget by design: the local Zustand/localStorage cart is
// the real cart. If the server is unreachable, the shopper never sees an
// error — we just log and move on. See components/cart-hydrator.tsx, which
// calls initCartSync() once, after it finishes reconciling on load.
//
// Every sync carries the cart's id (cartRef). The last sync of a page being
// left can reach the server after the order it led to: the server then
// answers with what is really in the cart, and never brings the ordered items
// back (lib/cart-server.ts).
import { newCartRef, useCartStore, type CartItem } from "./cart-store"
import { withLocalChanges } from "@/lib/cart-lines"

const SYNC_DEBOUNCE_MS = 500

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let started = false
// zustand's persist middleware unconditionally calls set(mergedState, true)
// during rehydration (node_modules/zustand/esm/middleware.mjs) — for any
// browser that already has a `cart-storage` localStorage entry (even one
// representing an empty cart), the default merge spreads in a freshly
// JSON.parse'd `items` array, which is a different array reference from
// whatever was in memory even though the content is identical `[]`. Our
// subscribe callback below only checks reference equality, so that
// rehydration was read as "the cart changed" and synced an empty cart to
// the server on effectively every page load — creating a fresh, pointless
// guest cart + cookie for visitors who never touched the cart at all.
// Guarding on "has this session ever actually held an item" fixes it
// without weakening the real case: a cart that genuinely goes from
// non-empty back to empty (items added then removed) still syncs correctly.
let everHadItems = false
// True while taking over a change another tab made: that tab syncs it
let fromOtherTab = false
let pushing = false

/** The cart's id, giving it one first if it's new or from before ids existed. */
export function ensureCartRef(): string {
  const { cartRef, items } = useCartStore.getState()
  if (cartRef) return cartRef
  const created = newCartRef()
  // unsynced: the server doesn't know a cart by this id yet
  useCartStore.setState({ cartRef: created, unsynced: items.length > 0 })
  return created
}

export function serializeItemsForSync() {
  return useCartStore.getState().items.map((item) => ({
    product: item.productId,
    quantity: item.quantity,
    selectedSize: item.selectedSize,
    flashSale: item.flashSale,
    ritual: item.ritual,
  }))
}

/**
 * Takes over the server's cart, keeping what the shopper changed since
 * `before` (while the request was under way). `ordered`: the cart we had was
 * bought, so what's left is a new cart.
 */
export function adoptServerCart(serverItems: CartItem[], before: CartItem[], ordered = false) {
  const now = useCartStore.getState().items
  const items = withLocalChanges(serverItems, before, now)
  useCartStore.setState({
    items,
    ...(ordered ? { cartRef: newCartRef() } : {}),
    unsynced: now !== before || (ordered && items.length > 0),
  })
}

async function pushCartToServer(keepalive = false) {
  const cartRef = ensureCartRef()
  const { items } = useCartStore.getState()
  try {
    const res = await fetch("/api/cart", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: serializeItemsForSync(), cartRef }),
      // keepalive lets this last sync survive the page unloading — used for
      // the pagehide/visibilitychange flush below. fetch(keepalive) is used
      // instead of navigator.sendBeacon because sendBeacon can only send
      // same-origin POST and can't carry our PUT/JSON contract.
      keepalive,
    })
    const data = res.ok ? await res.json() : null
    const current = useCartStore.getState()
    if (!data || current.cartRef !== cartRef) return // failed, or another cart by now
    if (Array.isArray(data.items)) adoptServerCart(data.items, items, !!data.ordered)
    else if (current.items === items) useCartStore.setState({ unsynced: false })
  } catch (err) {
    // Best-effort mirror — never let a sync failure affect the shopping cart.
    console.error("[cart-sync] failed to sync cart to server:", err)
  }
}

// One at a time: on a slow connection an older sync could otherwise arrive
// after a newer one and undo it.
async function syncNow() {
  if (pushing) return
  pushing = true
  try {
    let sent: CartItem[] | null = null
    // Again if the cart changed meanwhile (a failed sync waits for the next change or page)
    while (useCartStore.getState().unsynced && useCartStore.getState().items !== sent) {
      sent = useCartStore.getState().items
      await pushCartToServer()
    }
  } finally {
    pushing = false
  }
}

function scheduleSync() {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(syncNow, SYNC_DEBOUNCE_MS)
}

// The page is being hidden or left: send what hasn't been confirmed yet, or
// only that the shopper was still here if everything has.
function flushNow() {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  const { items, cartRef, unsynced } = useCartStore.getState()
  if (unsynced) {
    pushCartToServer(true)
  } else if (items.length > 0 && cartRef) {
    fetch("/api/cart", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cartRef, touch: true }),
      keepalive: true,
    }).catch(() => {})
  }
}

/** If this cart was already ordered, takes the ordered items out. */
export async function dropOrderedItems() {
  const { items, cartRef } = useCartStore.getState()
  if (!cartRef || items.length === 0) return
  const res = await fetch(`/api/cart?ref=${encodeURIComponent(cartRef)}`, { cache: "no-store" })
  if (res.ok && (await res.json()).ordered) await pushCartToServer()
}

// Reads the cart other tabs saved, so this one doesn't show or save an old copy
function readOtherTabs() {
  fromOtherTab = true
  try {
    useCartStore.persist.rehydrate()
  } finally {
    fromOtherTab = false
  }
}

/** Idempotent — safe to call more than once (components/cart-hydrator.tsx does). */
export function initCartSync() {
  if (started || typeof window === "undefined") return
  started = true

  everHadItems = useCartStore.getState().items.length > 0

  useCartStore.subscribe((state, prevState) => {
    if (state.items === prevState.items) return
    if (fromOtherTab) {
      everHadItems ||= state.items.length > 0
      return
    }

    if (state.items.length > 0) {
      everHadItems = true
    } else if (!everHadItems) {
      // Still never had anything this session — this is the spurious
      // rehydration reference-change, not a real mutation. Don't create a
      // cart just to sync nothing.
      return
    }

    ensureCartRef()
    useCartStore.setState({ unsynced: true })
    scheduleSync()
  })

  window.addEventListener("storage", (event) => {
    if (event.key === useCartStore.persist.getOptions().name && event.newValue) readOtherTabs()
  })
  // Back button: the page comes back exactly as it was left, old cart included
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return
    readOtherTabs()
    dropOrderedItems().catch(() => {})
  })

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushNow()
  })
  window.addEventListener("pagehide", flushNow)

  // Changes the last page couldn't confirm, or a cart from before carts had ids
  if (everHadItems) ensureCartRef()
  if (useCartStore.getState().unsynced) scheduleSync()
}

/**
 * Sends guestPhone and/or whatsappConsent to the server cart, independent of
 * the items-sync subscription above — used by components/checkout-form.tsx
 * when the phone field is confirmed or the WhatsApp-consent checkbox
 * changes. Deliberately omits `items` from the body: app/api/cart/route.ts
 * treats a missing `items` key as "don't touch the cart's items," so this
 * can't accidentally wipe the cart. Same fire-and-forget posture as the rest
 * of this file — a failed sync here must never block or error the checkout
 * form.
 */
export async function syncCartContactInfo(fields: { guestPhone?: string; whatsappConsent?: boolean }) {
  try {
    await fetch("/api/cart", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    })
  } catch (err) {
    console.error("[cart-sync] failed to sync contact info:", err)
  }
}
