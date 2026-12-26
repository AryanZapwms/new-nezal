// lib/cod-backfill.ts
//
// The rules of scripts/backfill-cod-status.ts: what an old COD order's status
// would be, from what is already saved. Anything the saved data doesn't settle
// is left as "Not set" for a person. Never suggests "received".
import { COD_ORDER_FILTER } from "./cod-status"

const DAY_MS = 24 * 60 * 60 * 1000
/** Not delivered after this long: more likely a missed update than a parcel still on its way. */
export const STALE_DAYS = 30

export type Suggestion = { status: "to_collect" | "collected" | "returned" } | { status: null; why: string }

export function suggestCodStatus(order: any, now = new Date()): Suggestion {
  const shipping = order.shippingStatus ?? "not_shipped"
  if (order.cancellation?.status === "completed" && order.cancellation?.type === "return") {
    return { status: null, why: "Return completed: the cash may have been collected first" }
  }
  if (order.orderStatus === "cancelled" || ["cancelled", "rto_initiated", "rto_delivered"].includes(shipping)) {
    return { status: "returned" }
  }
  if (order.paymentStatus === "completed" || order.paymentStatus === "failed" || order.paymentStatus === "refunded") {
    return { status: null, why: `Payment status was set to "${order.paymentStatus}" by hand` }
  }
  if (shipping === "delivered") return { status: "collected" }
  if (order.orderStatus === "delivered") {
    return { status: null, why: "Marked delivered by hand, not reported by Shiprocket" }
  }
  if (now.getTime() - new Date(order.createdAt).getTime() > STALE_DAYS * DAY_MS) {
    return { status: null, why: `Not delivered after ${STALE_DAYS} days: check in Shiprocket` }
  }
  return { status: "to_collect" }
}

const FIELDS = ["orderNumber", "totalAmount", "createdAt", "orderStatus", "shippingStatus", "paymentStatus", "cancellation.status", "cancellation.type"]

/** Works out every old order, and saves the settled ones only if `apply` is true. */
export async function backfillCodStatus(orders: any, options: { apply: boolean; now?: Date }) {
  const now = options.now ?? new Date()
  const old: any[] = await orders
    .find({ $and: [COD_ORDER_FILTER, { "codTracking.status": null }] }, { projection: Object.fromEntries(FIELDS.map((f) => [f, 1])) })
    .sort({ createdAt: 1 })
    .toArray()
  const plan = old.map((order) => ({ order, ...suggestCodStatus(order, now) }))
  const settled = plan.filter((p) => p.status)

  let saved = 0
  if (options.apply && settled.length) {
    const res = await orders.bulkWrite(
      settled.map(({ order, status }) => ({
        updateOne: {
          // Skipped if the order changed since it was read
          filter: {
            _id: order._id,
            "codTracking.status": null,
            orderStatus: order.orderStatus ?? null,
            shippingStatus: order.shippingStatus ?? null,
          },
          update: {
            $set: { "codTracking.status": status },
            $push: { "codTracking.history": { from: null, to: status, at: now, by: "Script for old orders" } },
          },
        },
      })),
      { ordered: false }
    )
    saved = res.modifiedCount
  }
  return { plan, saved }
}
