// app/api/cart/route.ts
//
// Server-side mirror of the Zustand cart. GET is read-only and never mints a
// guest cart token. PUT accepts a partial update: `items`, when present,
// replaces the server copy of the cart wholesale (lib/store/cart-sync.ts
// always sends this on every real cart mutation); `guestPhone` and/or
// `whatsappConsent`, when present, are set independently
// (components/checkout-form.tsx sends these alone, without `items`, when
// the phone field is confirmed or the WhatsApp-consent checkbox changes —
// see lib/store/cart-sync.ts's syncCartContactInfo). `items` is genuinely
// optional here, not just "empty array means clear" — omitting it must
// leave the cart's items untouched, or every contact-info-only PUT would
// silently wipe the shopper's cart.
//
// `cartRef` is the browser cart's id. If that cart was already ordered, GET
// says so (`ordered`), and PUT doesn't bring the ordered items back. Whenever
// PUT saved something other than what was sent, it answers with the `items`
// that are really in the cart now — see lib/cart-server.ts.
// `touch` (sent when a page with a synced cart is left) only records activity.
import { NextRequest, NextResponse } from "next/server"
import { connectDB } from "@/lib/db"
import { Cart } from "@/lib/models/cart"
import {
  resolveCartIdentity,
  findOrderedCart,
  getSerializedCartForIdentity,
  parseCartRef,
  sanitizeCartItems,
  sanitizeGuestPhone,
  saveSyncedCart,
  setCartTokenCookie,
} from "@/lib/cart-server"

export async function GET(request: NextRequest) {
  try {
    await connectDB()
    const identity = await resolveCartIdentity(request)
    const { items, guestPhone, whatsappConsent } = await getSerializedCartForIdentity(identity)
    const ordered = !!(await findOrderedCart(parseCartRef(request.nextUrl.searchParams.get("ref"))))
    return NextResponse.json({ items, guestPhone, whatsappConsent, ordered })
  } catch (error) {
    console.error("Error fetching cart:", error)
    return NextResponse.json({ error: "Failed to fetch cart" }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))

    await connectDB()
    const identity = await resolveCartIdentity(request)
    const ref = parseCartRef(body?.cartRef)

    if (body?.touch === true) {
      if (ref) await Cart.updateOne({ refs: ref, status: "active" }, { $set: { lastActivityAt: new Date() } })
      return NextResponse.json({ success: true })
    }

    // One atomic $set rather than load → mutate → save(). The client fires
    // several PUTs for the same cart close together (debounced item sync,
    // pagehide/visibilitychange flushes, contact-info syncs); with save(),
    // replacing `items` bumps __v and every concurrent save but one failed
    // with a VersionError. Items were already replaced wholesale, so
    // last-write-wins is the same semantics without the conflict.
    const $set: Record<string, unknown> = { lastActivityAt: new Date() }

    if (Array.isArray(body?.items)) {
      $set.items = sanitizeCartItems(body.items)
    }

    if (body?.guestPhone !== undefined) {
      // Invalid input (fails sanitization) is dropped rather than clearing
      // an already-stored phone — same "lightweight validation, ignore
      // garbage" posture as sanitizeCartItems.
      const cleanPhone = sanitizeGuestPhone(body.guestPhone)
      if (cleanPhone) $set.guestPhone = cleanPhone
    }

    if (typeof body?.whatsappConsent === "boolean") {
      $set.whatsappConsent = body.whatsappConsent
    }

    const { ordered, changed, newGuestToken, itemCount } = await saveSyncedCart(identity, ref, $set)

    const current = changed
      ? await getSerializedCartForIdentity(newGuestToken ? { kind: "guest", guestToken: newGuestToken } : identity)
      : null
    const res = NextResponse.json({ success: true, itemCount, ...(current ? { ordered, items: current.items } : {}) })
    if (newGuestToken) setCartTokenCookie(res, newGuestToken)
    return res
  } catch (error) {
    console.error("Error syncing cart:", error)
    // Sync failures must never surface to the shopper — lib/store/cart-sync.ts
    // already treats this as fire-and-forget and just logs client-side.
    return NextResponse.json({ success: false, error: "Failed to sync cart" }, { status: 500 })
  }
}
