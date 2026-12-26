// lib/cart-server.ts
//
// Shared server-side helpers for the Cart mirror: who a cart belongs to,
// finding/creating the active cart for that identity, and marking a cart
// converted once a purchase is actually confirmed. Used by app/api/cart/*
// and by the three payment-confirmation routes (COD in app/api/orders,
// CCAvenue's response callback, Razorpay's verify-payment route).
import crypto from "crypto"
import mongoose from "mongoose"
import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { connectDB } from "@/lib/db"
import { Cart } from "@/lib/models/cart"
import { User } from "@/lib/models/user"
import { getActiveFlashSaleMap, type FlashSaleInfo } from "@/lib/flashSale"
import { resolveCurrentPrice } from "@/lib/pricing"
import { isPackSize } from "@/lib/product-packs"
import { includingLines, toCartLines, withoutLines, type CartLine } from "@/lib/cart-lines"

export const CART_TOKEN_COOKIE = "nezal-cart-token"
const CART_TOKEN_MAX_AGE_SECONDS = 180 * 24 * 60 * 60 // ~180 days

// Admin "abandoned" is a derived label (status === "active" AND idle this
// long), not a stored state — see app/api/admin/carts/route.ts. Kept here,
// not on the model, so both routes read one constant.
export const CART_ABANDONED_THRESHOLD_MS = 24 * 60 * 60 * 1000 // 24 hours

export type CartIdentity =
  | { kind: "user"; userId: string }
  | { kind: "guest"; guestToken: string | null }

/**
 * Resolves who the current request's cart belongs to. Deliberately does NOT
 * trust session.user.id/role from the bare getServerSession() call — every
 * other route in this codebase (app/api/orders, app/api/admin/orders, ...)
 * re-derives identity from a User.findOne({email}) lookup instead of relying
 * on those JWT-sourced fields, and for good reason: they aren't reliably
 * populated by getServerSession() when called without authOptions. Trusting
 * session.user.id here originally caused logged-in customers' carts to be
 * silently written under a guest identity instead. Otherwise falls back to
 * the guest cart-token cookie, which may not exist yet.
 */
export async function resolveCartIdentity(request: NextRequest): Promise<CartIdentity> {
  return resolveCartIdentityFromGuestToken(request.cookies.get(CART_TOKEN_COOKIE)?.value || null)
}

/** Same as resolveCartIdentity, for callers without a NextRequest (Server
 *  Components read the cookie via next/headers and pass it in). */
export async function resolveCartIdentityFromGuestToken(guestToken: string | null): Promise<CartIdentity> {
  const session = await getServerSession()
  if (session?.user?.email) {
    await connectDB()
    const user = await User.findOne({ email: session.user.email }).select("_id")
    if (user) {
      return { kind: "user", userId: user._id.toString() }
    }
  }

  return { kind: "guest", guestToken }
}

/** Read-only lookup — never creates a cart or a guest token. Lean: callers
 *  needing a savable document use getOrCreateActiveCart instead. */
export async function findActiveCart(identity: CartIdentity) {
  await connectDB()
  if (identity.kind === "user") {
    return Cart.findOne({ user: identity.userId, status: "active" }).lean()
  }
  if (!identity.guestToken) return null
  return Cart.findOne({ guestToken: identity.guestToken, status: "active" }).lean()
}

async function createActiveCartSafely(fields: Record<string, unknown>) {
  try {
    return await Cart.create({ ...fields, status: "active", items: [], lastActivityAt: new Date() })
  } catch (err: any) {
    // Duplicate key on the partial unique index — another request for the
    // same identity won the race and created it first. Use theirs.
    if (err?.code === 11000) {
      const existing = await Cart.findOne({ ...fields, status: "active" })
      if (existing) return existing
    }
    throw err
  }
}

/**
 * Finds the identity's active cart, creating one if it doesn't exist yet
 * (a guest token is minted here if the caller didn't already have one —
 * the caller is responsible for setting it on the response via
 * setCartTokenCookie when newGuestToken is non-null). If a cart exists but
 * has already converted/merged/abandoned, a fresh active cart is started
 * rather than reopening it, so historical carts stay immutable.
 */
export async function getOrCreateActiveCart(identity: CartIdentity) {
  await connectDB()

  if (identity.kind === "user") {
    const cart =
      (await Cart.findOne({ user: identity.userId, status: "active" })) ||
      (await createActiveCartSafely({ user: identity.userId }))
    return { cart, newGuestToken: null as string | null }
  }

  const token = identity.guestToken || crypto.randomUUID()
  const newGuestToken = identity.guestToken ? null : token

  const cart =
    (await Cart.findOne({ guestToken: token, status: "active" })) ||
    (await createActiveCartSafely({ guestToken: token }))

  return { cart, newGuestToken }
}

// ─── Orders and late syncs ────────────────────────────────────────────────
// The browser sends its cart one last time as a page is left, and that can
// reach us after the order has already converted the cart. Every sync carries
// the browser cart's id (cartRef). An order closes the ids of the cart it
// converts, and a sync with a closed id can only add what wasn't ordered.

/** A browser cart id from a request, or null if missing or malformed. */
export function parseCartRef(raw: unknown): string | null {
  return typeof raw === "string" && /^[A-Za-z0-9-]{8,64}$/.test(raw) ? raw : null
}

/** The converted cart this browser cart was ordered with, if it was. */
export async function findOrderedCart(ref: string | null): Promise<{ orderedItems: CartLine[] } | null> {
  if (!ref) return null
  await connectDB()
  const cart: any = await Cart.findOne({ refs: ref, status: "converted" })
    .sort({ convertedAt: -1 })
    .select("orderedItems")
    .lean()
  return cart ? { orderedItems: cart.orderedItems ?? [] } : null
}

/** Links a browser cart id to an active cart. False if the cart isn't active any more. */
export async function addCartRef(cartId: mongoose.Types.ObjectId | string, ref: string | null): Promise<boolean> {
  if (!ref) return true
  const result = await Cart.updateOne({ _id: cartId, status: "active" }, { $addToSet: { refs: ref } })
  return result.matchedCount > 0
}

const MAX_TRIES = 5

/** Adds items to the identity's active cart, without touching what's there. */
async function addItemsToActiveCart(identity: CartIdentity, items: any[]) {
  let newGuestToken: string | null = null
  for (let i = 0; i < MAX_TRIES && items.length > 0; i++) {
    const { cart, newGuestToken: minted } = await getOrCreateActiveCart(
      newGuestToken ? { kind: "guest", guestToken: newGuestToken } : identity,
    )
    newGuestToken = minted ?? newGuestToken
    const current = cart.toObject()
    // Only if nobody changed the cart since it was read
    const result = await Cart.updateOne(
      { _id: cart._id, status: "active", updatedAt: current.updatedAt },
      { $set: { items: includingLines(current.items as any[], items), lastActivityAt: new Date() } },
    )
    if (result.matchedCount > 0) break
  }
  return newGuestToken
}

/**
 * Saves a sync from the browser. `$set` replaces the cart's items (and contact
 * fields), with two exceptions. If the browser cart was already ordered, only
 * items that weren't part of the order are added. If the active cart has never
 * seen this browser cart, its items (from another device, or moved there by
 * convertCart) are kept too. `changed` tells the browser to take over the result.
 */
export async function saveSyncedCart(
  identity: CartIdentity,
  ref: string | null,
  $set: { items?: SanitizedCartItem[] } & Record<string, unknown>,
): Promise<{ ordered: boolean; changed: boolean; newGuestToken: string | null; itemCount: number }> {
  let newGuestToken: string | null = null
  let itemCount = $set.items?.length ?? 0
  let changed = false

  for (let i = 0; i < MAX_TRIES; i++) {
    const owner: CartIdentity = newGuestToken ? { kind: "guest", guestToken: newGuestToken } : identity

    const orderedCart = await findOrderedCart(ref)
    if (orderedCart) {
      const minted = await addItemsToActiveCart(owner, withoutLines($set.items ?? [], orderedCart.orderedItems))
      return { ordered: true, changed: true, newGuestToken: minted ?? newGuestToken, itemCount }
    }

    const { cart, newGuestToken: minted } = await getOrCreateActiveCart(owner)
    newGuestToken = minted ?? newGuestToken
    if (!$set.items) itemCount = cart.items.length
    let update = $set

    if (ref) {
      const { items: existing, refs } = cart.toObject() as any
      if ($set.items && existing.length > 0 && !refs?.includes(ref)) {
        const items = includingLines($set.items as any[], existing)
        changed = items.length !== $set.items.length || items.some((item, index) => item !== $set.items![index])
        update = { ...$set, items }
      }
      // Link first, then look again: an order placed in between either
      // converts this cart (the write below finds nothing) or shows up here.
      if (!(await addCartRef(cart._id, ref))) continue
      if (await findOrderedCart(ref)) {
        // Only if still active: the ordered cart itself must keep it
        await Cart.updateOne({ _id: cart._id, status: "active" }, { $pull: { refs: ref } })
        continue
      }
    }

    // status: "active" guard — if the cart converted/merged in the meantime,
    // leave that history alone rather than writing into it.
    const result = await Cart.updateOne({ _id: cart._id, status: "active" }, { $set: update })
    if (result.matchedCount > 0 || !ref) break
  }
  return { ordered: false, changed, newGuestToken, itemCount }
}

/**
 * Converts one active cart for a confirmed order. Anything in it that wasn't
 * ordered (added in another tab while paying, say) moves to a new cart.
 * A null from `orderedFrom` means the whole cart was ordered.
 */
async function convertCart(
  filter: Record<string, unknown>,
  orderId: mongoose.Types.ObjectId | string,
  orderedFrom: (cart: any) => CartLine[] | null,
): Promise<boolean> {
  await connectDB()
  const found: any = await Cart.findOne({ ...filter, status: "active" }).lean()
  if (!found) return false

  const ordered = orderedFrom(found)
  const cart: any = await Cart.findOneAndUpdate(
    { _id: found._id, status: "active" }, // no-op if it already converted/isn't active
    {
      status: "converted",
      convertedOrderId: orderId,
      convertedAt: new Date(),
      orderedItems: ordered ?? toCartLines(found.items),
    },
    { returnDocument: "before" },
  ).lean()
  if (!cart) return false

  // A browser whose first syncs overlapped can have a second cart with the same items
  const lines = ordered ?? toCartLines(cart.items)
  for (const copy of (cart.refs?.length ? await Cart.find({ refs: { $in: cart.refs }, status: "active" }).lean() : []) as any[]) {
    await Cart.updateOne(
      { _id: copy._id, status: "active", updatedAt: copy.updatedAt },
      { $set: { items: withoutLines(copy.items, lines) }, $pullAll: { refs: cart.refs } },
    )
  }

  const owner: CartIdentity = cart.user
    ? { kind: "user", userId: String(cart.user) }
    : { kind: "guest", guestToken: cart.guestToken }
  await addItemsToActiveCart(owner, withoutLines(cart.items, lines))
  return true
}

export async function markCartConverted(
  cartId: mongoose.Types.ObjectId | string | null | undefined,
  orderId: mongoose.Types.ObjectId | string,
  orderedItems?: any[],
) {
  if (!cartId) return
  await convertCart({ _id: cartId }, orderId, () => (orderedItems ? toCartLines(orderedItems) : null))
}

/**
 * Remembers which cart a Shiprocket checkout was started from and what was in
 * it (app/api/shiprocket/initiate-checkout). Not called for Shop Now.
 */
export async function recordCartCheckout(
  identity: CartIdentity,
  ref: string | null,
  checkoutOrderId: string,
  items: any[],
): Promise<string | null> {
  const { cart, newGuestToken } = await getOrCreateActiveCart(identity)
  if (!(await findOrderedCart(ref))) await addCartRef(cart._id, ref)
  await Cart.updateOne(
    { _id: cart._id, status: "active" },
    {
      $push: {
        checkouts: {
          $each: [{ orderId: checkoutOrderId, items: toCartLines(items), startedAt: new Date() }],
          $slice: -10,
        },
      },
    },
  )
  return newGuestToken
}

/** Converts the cart a Shiprocket checkout was started from, once its order is confirmed. */
export async function convertCartForCheckout(
  checkoutOrderId: string | null | undefined,
  orderId: mongoose.Types.ObjectId | string,
): Promise<boolean> {
  if (!checkoutOrderId) return false
  return convertCart(
    { "checkouts.orderId": checkoutOrderId },
    orderId,
    (cart) => cart.checkouts.find((c: any) => c.orderId === checkoutOrderId)?.items ?? null,
  )
}

/**
 * For the success page of an order placed OFF our site (Shiprocket Custom
 * Checkout). Normally the cart was already converted when the order was
 * confirmed (convertCartForCheckout) and this does nothing. Otherwise (the
 * checkout wasn't recorded) it converts the visitor's own cart, but only one
 * that existed before the order and was last touched before it (plus a small
 * grace window). An order or checkout converts at most one cart, so reopening
 * an old success URL can't swallow a newer one.
 */
const OFFSITE_CONVERSION_GRACE_MS = 10 * 60 * 1000

export async function convertCartForOffsiteOrder(
  identity: CartIdentity,
  orderId: mongoose.Types.ObjectId | string,
  orderCreatedAt: Date,
  checkoutOrderId?: string | null,
) {
  const owner =
    identity.kind === "user"
      ? { user: identity.userId }
      : identity.guestToken
        ? { guestToken: identity.guestToken }
        : null
  if (!owner) return

  await connectDB()
  if (await Cart.exists({ convertedOrderId: orderId })) return
  if (checkoutOrderId && (await Cart.exists({ "checkouts.orderId": checkoutOrderId, status: "converted" }))) return
  await convertCart(
    {
      ...owner,
      createdAt: { $lte: new Date(orderCreatedAt) },
      lastActivityAt: { $lte: new Date(new Date(orderCreatedAt).getTime() + OFFSITE_CONVERSION_GRACE_MS) },
    },
    orderId,
    (cart) => cart.checkouts?.at(-1)?.items ?? null,
  )
}

export function setCartTokenCookie(res: NextResponse, token: string) {
  res.cookies.set(CART_TOKEN_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: CART_TOKEN_MAX_AGE_SECONDS,
    path: "/",
  })
}

export function clearCartTokenCookie(res: NextResponse) {
  res.cookies.set(CART_TOKEN_COOKIE, "", { path: "/", maxAge: 0 })
}

// Mirrors sanitizePhone in app/api/orders/route.ts (kept separate rather
// than importing from there, since that one isn't exported — same
// normalization: strip to digits, drop a "91" country-code prefix or a
// leading "0", require exactly 10 digits left). Used to clean
// guestPhone before it's stored on Cart (see app/api/cart/route.ts and
// components/checkout-form.tsx), so it lands in the same canonical form
// User.phone and the WhatsApp opt-out list already use.
export function sanitizeGuestPhone(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  let digits = raw.replace(/\D/g, "")
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2)
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1)
  return digits.length === 10 ? digits : null
}

// ─── Item validation (lightweight — see app/api/cart/route.ts) ────────────
// Real stock/price/availability checks stay in the checkout/order APIs;
// this only guards against structurally invalid data landing in the mirror.

const VALID_UNITS = ["ml", "l", "g", "kg"]
const MAX_QUANTITY = 999
const MAX_ITEMS = 200

export interface SanitizedCartItem {
  product: string
  quantity: number
  selectedSize?: {
    size?: string
    unit?: string
    quantity?: number
    price?: number
    discountPrice?: number
    stock?: number
    sku?: string
  }
  flashSale?: {
    saleId?: string
    saleName?: string
    discountPercent?: number
    endsAt?: string
  }
  ritual?: { slug?: string; name?: string }
}

function toFiniteNumber(value: unknown): number | undefined {
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

export function sanitizeCartItems(rawItems: unknown): SanitizedCartItem[] {
  if (!Array.isArray(rawItems)) return []

  const sanitized: SanitizedCartItem[] = []

  for (const raw of rawItems.slice(0, MAX_ITEMS)) {
    if (!raw || typeof raw !== "object") continue

    const productId = (raw as any).product ?? (raw as any).productId
    if (typeof productId !== "string" || !mongoose.Types.ObjectId.isValid(productId)) continue

    const quantity = toFiniteNumber((raw as any).quantity)
    if (quantity === undefined || quantity < 1) continue

    const item: SanitizedCartItem = {
      product: productId,
      quantity: Math.min(Math.floor(quantity), MAX_QUANTITY),
    }

    const s = (raw as any).selectedSize
    if (s && typeof s === "object") {
      item.selectedSize = {
        size: typeof s.size === "string" ? s.size : undefined,
        unit: VALID_UNITS.includes(s.unit) ? s.unit : undefined,
        quantity: toFiniteNumber(s.quantity),
        price: toFiniteNumber(s.price),
        discountPrice: toFiniteNumber(s.discountPrice),
        stock: toFiniteNumber(s.stock),
        sku: typeof s.sku === "string" ? s.sku : undefined,
      }
    }

    const fs = (raw as any).flashSale
    if (fs && typeof fs === "object" && fs.saleId) {
      item.flashSale = {
        saleId: String(fs.saleId),
        saleName: typeof fs.saleName === "string" ? fs.saleName : undefined,
        discountPercent: toFiniteNumber(fs.discountPercent),
        endsAt: typeof fs.endsAt === "string" ? fs.endsAt : undefined,
      }
    }

    const ritual = (raw as any).ritual
    if (ritual && typeof ritual === "object" && ritual.slug) {
      item.ritual = {
        slug: String(ritual.slug),
        name: typeof ritual.name === "string" ? ritual.name : undefined,
      }
    }

    sanitized.push(item)
  }

  return sanitized
}

/**
 * Shapes cart items back into the client CartItem[] shape (lib/store/
 * cart-store.ts) for hydration/merge responses. Populates product display
 * fields fresh rather than trusting anything the client last synced, and
 * drops items whose product was deleted since. Always queries `.lean()` so
 * nested subdocuments (selectedSize/flashSale/ritual) come back as plain
 * objects that are safe to spread/serialize.
 */
function shapeLeanCartItems(items: any[], flashSaleMap: Map<string, FlashSaleInfo>) {
  return items
    .filter((item) => !!item.product)
    .map((item) => {
      const product = item.product
      // A pack is priced from the product's own saved pack (the stored
      // selectedSize doesn't carry packOf), so it keeps its price in a flash sale.
      const selected = item.selectedSize
      const livePack = selected?.size
        ? product.sizes?.find(
            (s: any) => isPackSize(s) && s.size === selected.size && (selected.sku ? s.sku === selected.sku : true)
          )
        : null
      const resolved = resolveCurrentPrice(product, flashSaleMap, livePack ?? item.selectedSize ?? null)

      return {
        productId: product._id.toString(),
        name: product.name,
        price: resolved.price,
        discountPrice: resolved.discountPrice,
        image: product.image,
        quantity: item.quantity,
        selectedSize: item.selectedSize ?? undefined,
        flashSale: resolved.flashSale ?? undefined,
        ritual: item.ritual ?? undefined,
      }
    })
}

// `salePercentage` is required (not just price/discountPrice) so
// lib/pricing.ts's resolveCurrentPrice can apply an active direct/collection
// sale to a size's own price — matching the storefront's percentOff logic.
const CART_ITEM_PRODUCT_POPULATE = { path: "items.product", select: "name image price discountPrice salePercentage sizes" }

export interface SerializedCart {
  items: ReturnType<typeof shapeLeanCartItems>
  guestPhone: string | null
  whatsappConsent: boolean
}

/**
 * Read-only, serialized cart for a resolved identity — used by GET /api/cart.
 * Includes guestPhone/whatsappConsent alongside items (not just a bare items
 * array) so callers like components/whatsapp-discount-popup.tsx can decide
 * whether to render without a second round trip. Sole caller as of writing
 * is app/api/cart/route.ts's GET handler — safe to reshape.
 */
export async function getSerializedCartForIdentity(identity: CartIdentity): Promise<SerializedCart> {
  await connectDB()
  const filter =
    identity.kind === "user"
      ? { user: identity.userId, status: "active" }
      : identity.guestToken
        ? { guestToken: identity.guestToken, status: "active" }
        : null
  const empty: SerializedCart = { items: [], guestPhone: null, whatsappConsent: false }
  if (!filter) return empty

  const cart = await Cart.findOne(filter).populate(CART_ITEM_PRODUCT_POPULATE).lean()
  if (!cart) return empty
  const flashSaleMap = await getActiveFlashSaleMap()
  return {
    items: shapeLeanCartItems((cart as any).items, flashSaleMap),
    guestPhone: (cart as any).guestPhone ?? null,
    whatsappConsent: !!(cart as any).whatsappConsent,
  }
}

/** Read-only, serialized cart by id — used after PUT /api/cart/merge saves. */
export async function serializeCartForClient(cartId: mongoose.Types.ObjectId | string) {
  await connectDB()
  const cart = await Cart.findById(cartId).populate(CART_ITEM_PRODUCT_POPULATE).lean()
  if (!cart) return []
  const flashSaleMap = await getActiveFlashSaleMap()
  return shapeLeanCartItems((cart as any).items, flashSaleMap)
}
