// A cart must not come back after it was ordered, and nothing that wasn't
// ordered may be lost (lib/cart-server.ts, app/api/cart, app/api/cart/merge).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import mongoose from "mongoose"
import { NextRequest } from "next/server"
import { getServerSession } from "next-auth"
import { Cart } from "@/lib/models/cart"
import { Product } from "@/lib/models/product"
import { User } from "@/lib/models/user"
import { GET, PUT } from "@/app/api/cart/route"
import { POST as MERGE } from "@/app/api/cart/merge/route"
import {
  CART_TOKEN_COOKIE,
  convertCartForCheckout,
  convertCartForOffsiteOrder,
  markCartConverted,
  recordCartCheckout,
  type CartIdentity,
} from "@/lib/cart-server"
import { connectTestDb, disconnectTestDb } from "./setup-db"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))

beforeAll(connectTestDb)
afterAll(disconnectTestDb)

const TOKEN = "guest-token-1"
const REF = "browser-cart-1"
const REF2 = "browser-cart-2"
const orderId = () => new mongoose.Types.ObjectId()

let A: string, B: string, C: string, userId: string

const line = (product: string, quantity = 1, size?: string) => ({
  product,
  quantity,
  ...(size ? { selectedSize: { size, unit: "ml", quantity: 50, price: 100, stock: 50 } } : {}),
})

function request(path: string, method: string, body?: unknown, token: string | null = TOKEN) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { cookie: `${CART_TOKEN_COOKIE}=${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}
const sync = async (items: unknown[], cartRef?: string) => (await PUT(request("/api/cart", "PUT", { items, cartRef }))).json()
const merge = async (body?: unknown, token: string | null = null) =>
  (await MERGE(request("/api/cart/merge", "POST", body, token))).json()
const isOrdered = async (ref: string) => (await (await GET(request(`/api/cart?ref=${ref}`, "GET"))).json()).ordered

const active = async () => {
  const carts: any[] = await Cart.find({ status: "active" }).lean()
  return carts.flatMap((c) => c.items.map((i: any) => `${name(String(i.product))}${i.selectedSize?.size ?? ""}x${i.quantity}`)).sort()
}
const name = (id: string) => (id === A ? "A" : id === B ? "B" : "C")
const names = (items: any[]) => items.map((i) => `${name(i.productId)}x${i.quantity}`).sort()

beforeEach(async () => {
  await Promise.all([Cart.deleteMany({}), Product.deleteMany({}), User.deleteMany({})])
  vi.mocked(getServerSession).mockReset().mockResolvedValue(null)
  const make = (n: string) =>
    Product.collection.insertOne({ name: n, price: 100, stock: 50, sizes: [], image: "x.jpg", slug: n } as any)
  ;[A, B, C] = (await Promise.all(["pa", "pb", "pc"].map(make))).map((r) => String(r.insertedId))
  userId = String((await User.collection.insertOne({ email: "u@fake.test", name: "U" } as any)).insertedId)
})
const signIn = () => vi.mocked(getServerSession).mockResolvedValue({ user: { email: "u@fake.test" } } as any)

const shoppers: [string, () => CartIdentity, () => void][] = [
  ["guest", () => ({ kind: "guest", guestToken: TOKEN }), () => {}],
  ["signed in", () => ({ kind: "user", userId }), () => signIn()],
]

describe.each(shoppers)("after a Shiprocket cart order (%s)", (_name, identity, start) => {
  beforeEach(async () => {
    start()
    await sync([line(A, 2)], REF)
    await recordCartCheckout(identity(), REF, "sr-1", [line(A, 2)])
  })

  it("a late, repeated or simultaneous sync doesn't bring the cart back", async () => {
    expect(await convertCartForCheckout("sr-1", orderId())).toBe(true)
    const answers = await Promise.all([1, 2, 3].map(() => sync([line(A, 2)], REF)))
    expect(answers.every((a) => a.ordered && a.items.length === 0)).toBe(true)
    await sync([line(A, 2)], REF)
    expect(await active()).toEqual([])
    expect(await isOrdered(REF)).toBe(true)
  })

  it.each(Array.from({ length: 15 }, (_, i) => i + 1))("syncs racing with the order never bring it back (try %i)", async () => {
    await Promise.all([
      sync([line(A, 2)], REF),
      convertCartForCheckout("sr-1", orderId()),
      sync([line(A, 2)], REF),
      sync([line(A, 2)], REF),
    ])
    await sync([line(A, 2)], REF)
    expect(await active()).toEqual([])
  })

  it("keeps items added in another tab while paying, once", async () => {
    await sync([line(A, 3), line(B)], REF)
    await convertCartForCheckout("sr-1", orderId())
    expect(await active()).toEqual(["Ax1", "Bx1"])
    const late = await sync([line(A, 3), line(B)], REF)
    expect(names(late.items)).toEqual(["Ax1", "Bx1"])
    expect(await active()).toEqual(["Ax1", "Bx1"])
  })

  it("a late sync can't remove what was added after the order", async () => {
    await convertCartForCheckout("sr-1", orderId())
    await sync([line(C)], REF2)
    await sync([line(A, 2)], REF)
    expect(await active()).toEqual(["Cx1"])
  })

  it("the same product can be bought again afterwards", async () => {
    await convertCartForCheckout("sr-1", orderId())
    await sync([line(A, 2)], REF2)
    expect(await active()).toEqual(["Ax2"])
    expect(await isOrdered(REF2)).toBe(false)
  })

  it("a new cart's first sync keeps items another device put there", async () => {
    await convertCartForCheckout("sr-1", orderId())
    await sync([line(B)], "other-device")
    const res = await sync([line(C)], REF2)
    expect(names(res.items)).toEqual(["Bx1", "Cx1"])
    // Linked now, so removing an item works as usual
    await sync([line(C)], REF2)
    expect(await active()).toEqual(["Cx1"])
  })

  it("an unpaid or cancelled checkout leaves the cart alone", async () => {
    expect(await convertCartForCheckout("sr-other", orderId())).toBe(false)
    expect(await convertCartForCheckout(null, orderId())).toBe(false)
    expect(await active()).toEqual(["Ax2"])
    expect(await isOrdered(REF)).toBe(false)
  })

  it("reopening the success page leaves a newer cart alone", async () => {
    const id = orderId()
    await convertCartForCheckout("sr-1", id)
    await sync([line(B)], REF2)
    await convertCartForOffsiteOrder(identity(), id, new Date(Date.now() + 60_000), "sr-1")
    // Even for another order record of the same checkout
    await convertCartForOffsiteOrder(identity(), orderId(), new Date(Date.now() + 60_000), "sr-1")
    expect(await active()).toEqual(["Bx1"])
  })

  it("falls back to the visitor's own cart when the checkout id didn't match", async () => {
    await sync([line(A, 2), line(B)], REF)
    const id = orderId()
    await convertCartForOffsiteOrder(identity(), id, new Date(Date.now() + 1000), "sr-unknown")
    expect(await active()).toEqual(["Bx1"])
    await convertCartForOffsiteOrder(identity(), id, new Date(Date.now() + 1000), "sr-unknown")
    expect(await active()).toEqual(["Bx1"])
  })

  it("the fallback ignores a cart made after the order", async () => {
    await convertCartForOffsiteOrder(identity(), orderId(), new Date(Date.now() - 60_000), "sr-unknown")
    expect(await active()).toEqual(["Ax2"])
  })

  it("leaving a page with a synced cart only records activity", async () => {
    await Cart.updateMany({}, { $set: { lastActivityAt: new Date(0) } })
    await PUT(request("/api/cart", "PUT", { cartRef: REF, touch: true }))
    expect((await Cart.findOne().lean() as any).lastActivityAt.getTime()).toBeGreaterThan(0)
    await convertCartForCheckout("sr-1", orderId())
    await PUT(request("/api/cart", "PUT", { cartRef: REF, touch: true }))
    expect(await Cart.countDocuments({ status: "active" })).toBe(0)
  })
})

describe("our own checkout", () => {
  it("takes out only what was ordered, size by size", async () => {
    await sync([line(A, 1, "50"), line(A, 1, "100"), line(B)], REF)
    const cart: any = await Cart.findOne().lean()
    await markCartConverted(cart._id, orderId(), [line(A, 1, "50")])
    expect(await active()).toEqual(["A100x1", "Bx1"])
  })
})

describe("first syncs that overlapped", () => {
  it("empties the second guest cart too", async () => {
    await Promise.all([PUT(request("/api/cart", "PUT", { items: [line(A)], cartRef: REF }, null)), PUT(request("/api/cart", "PUT", { items: [line(A)], cartRef: REF }, null))])
    expect(await Cart.countDocuments()).toBe(2)
    const cart: any = await Cart.findOne().lean()
    await recordCartCheckout({ kind: "guest", guestToken: cart.guestToken }, REF, "sr-1", [line(A)])
    await convertCartForCheckout("sr-1", orderId())
    expect(await active()).toEqual([])
  })
})

describe("signed-in page load (merge)", () => {
  beforeEach(signIn)

  it("reports an ordered cart, and keeps unsynced items that weren't ordered", async () => {
    await sync([line(A)], REF)
    await recordCartCheckout({ kind: "user", userId }, REF, "sr-1", [line(A)])
    await convertCartForCheckout("sr-1", orderId())
    const res = await merge({ cartRef: REF, items: [line(A), line(B)] })
    expect(res.ordered).toBe(true)
    expect(names(res.items)).toEqual(["Bx1"])
  })

  it("doesn't double unsynced items the account's cart already has", async () => {
    await sync([line(A, 2)], REF)
    expect(names((await merge({ cartRef: REF2, items: [line(A, 2)] })).items)).toEqual(["Ax2"])
    expect(names((await merge({ cartRef: REF2, items: [line(A, 1)] })).items)).toEqual(["Ax1"])
  })

  it("an order started as a guest converts the account's cart after signing in", async () => {
    vi.mocked(getServerSession).mockResolvedValue(null)
    await sync([line(A)], REF)
    await recordCartCheckout({ kind: "guest", guestToken: TOKEN }, REF, "sr-1", [line(A)])
    signIn()
    expect(names((await merge({ cartRef: REF }, TOKEN)).items)).toEqual(["Ax1"])
    await convertCartForCheckout("sr-1", orderId())
    expect(await active()).toEqual([])
    expect((await merge({ cartRef: REF })).ordered).toBe(true)
  })
})

describe("cart ids", () => {
  it("ignores malformed ones", async () => {
    await PUT(request("/api/cart", "PUT", { items: [line(A)], cartRef: { $ne: null } }))
    await PUT(request("/api/cart", "PUT", { items: [line(A)], cartRef: "x".repeat(500) }))
    expect((await Cart.findOne().lean() as any).refs).toBeUndefined()
  })
})
