// lib/cod-tracking.ts
//
// Every change to an order's codTracking after the order is placed. Each one
// is a single conditional update, so late, repeated or simultaneous calls
// can't move an order backwards:
//
//   to_collect -> collected | returned    (Shiprocket, cancellation)
//   collected  -> returned                (only once the parcel is back with us)
//   not set | to_collect | collected -> received   (admin, by hand or from
//                              Shiprocket's payout file), and undo
//
// Nothing here but the admin's undo ever changes "received".
import { randomUUID } from "crypto"
import { Order } from "@/lib/models/order"
import { COD_ORDER_FILTER, codStateOf, type CodState } from "@/lib/cod-status"
import { addDays, indiaDay, indiaDayStart } from "@/lib/india-time"

export const RETURNED_SHIPPING = ["rto_initiated", "rto_delivered", "cancelled"]

/** Shiprocket reported the parcel delivered. Does nothing unless the order's shipping status agrees. */
export async function markCodCollected(orderId: unknown, by: string, now = new Date()) {
  const res = await Order.updateOne(
    { _id: orderId, "codTracking.status": "to_collect", shippingStatus: "delivered", $and: [COD_ORDER_FILTER] } as any,
    {
      $set: { "codTracking.status": "collected", "codTracking.collectedAt": now },
      $push: { "codTracking.history": { from: "to_collect", to: "collected", at: now, by } },
    } as any
  )
  return res.modifiedCount === 1
}

/**
 * The parcel is coming back or the order is cancelled. Cash that was already
 * collected stays "collected" (Shiprocket still owes it) unless the parcel is
 * back with us, which means it was never handed over.
 */
export async function markCodReturned(orderId: unknown, by: string, now = new Date()) {
  const move = (from: string, shippingStatus: string[]) =>
    Order.updateOne(
      { _id: orderId, "codTracking.status": from, shippingStatus: { $in: shippingStatus }, $and: [COD_ORDER_FILTER] } as any,
      {
        $set: { "codTracking.status": "returned", "codTracking.returnedAt": now },
        $push: { "codTracking.history": { from, to: "returned", at: now, by } },
      } as any
    )
  const first = await move("to_collect", RETURNED_SHIPPING)
  const second = first.modifiedCount ? null : await move("collected", ["rto_delivered"])
  return first.modifiedCount + (second?.modifiedCount ?? 0) === 1
}

/** For an order that was just cancelled. Never throws: the cancellation itself is already saved. */
export async function releaseCancelledCod(orderId: unknown, by: string) {
  try {
    await markCodReturned(orderId, by)
  } catch (err) {
    console.error(`COD status update failed for cancelled order ${orderId}:`, err)
  }
}

export interface CodUpdateResult {
  updated: string[]
  skipped: { id: string; orderNumber: string | null; reason: string }[]
}

const LIST_FIELDS =
  "orderNumber createdAt orderStatus shippingStatus paymentMethod paymentStatus shiprocketPaymentType codCharge codTracking"

interface Receipt {
  receivedOn: Date
  reference: string | null
  admin: string
  now: Date
  batch: string
  /** Only from Shiprocket's payout file */
  payout?: { crfId: string; amount: number; note: string | null }
}

/** The change that marks an order in state `from` (null: no status) as received */
function receivedUpdate(from: string | null, { receivedOn, reference, admin, now, batch, payout }: Receipt) {
  const { crfId, amount, note } = payout ?? {}
  return {
    $set: {
      "codTracking.status": "received",
      "codTracking.receivedOn": receivedOn,
      "codTracking.reference": reference,
      "codTracking.receivedBy": admin,
      "codTracking.receivedAt": now,
      "codTracking.receivedFrom": from ?? "not_set",
      "codTracking.batch": batch,
      ...(payout && { "codTracking.crfId": crfId, "codTracking.receivedAmount": amount, ...(note && { "codTracking.receivedNote": note }) }),
    },
    $push: {
      "codTracking.history": {
        from, to: "received", at: now, by: admin, receivedOn, reference,
        ...(payout && { crfId, amount, ...(note && { note }) }),
      },
    },
  }
}

/** An admin confirms Shiprocket paid us for these orders. `day` is the India day the money arrived. */
export async function markCodReceived(input: {
  orderIds: string[]
  day: string
  reference: string | null
  admin: string
}): Promise<CodUpdateResult> {
  const { orderIds, day, reference, admin } = input
  const now = new Date()
  const receivedOn = indiaDayStart(day)
  const dayEnd = indiaDayStart(addDays(day, 1))
  // Marks the orders this call changed, so the answer is exact even if two admins act at once
  const batch = randomUUID()

  for (const from of [null, "to_collect", "collected"]) {
    await Order.updateMany(
      {
        _id: { $in: orderIds },
        "codTracking.status": from,
        createdAt: { $lt: dayEnd },
        // An old order without a status: nothing to receive if it was returned or cancelled
        ...(from === null && { orderStatus: { $ne: "cancelled" }, shippingStatus: { $nin: RETURNED_SHIPPING } }),
        $and: [COD_ORDER_FILTER],
      } as any,
      receivedUpdate(from, { receivedOn, reference, admin, now, batch }) as any
    )
  }

  return report(orderIds, (order) => order.codTracking?.batch === batch, (order, state) => {
    if (state === "received") return "Already received"
    if (state === "returned" || order.orderStatus === "cancelled" || RETURNED_SHIPPING.includes(order.shippingStatus)) {
      return "Returned or cancelled, nothing to collect"
    }
    if (new Date(order.createdAt) >= dayEnd) return `Placed on ${indiaDay(new Date(order.createdAt))}, after the date given`
    return "Changed by someone else, try again"
  })
}

export interface PayoutReceipt {
  /** The order as it was when its row was checked; it is only marked if none of this changed */
  order: {
    _id: unknown
    orderNumber: string
    totalAmount: number
    orderStatus?: string | null
    shippingStatus?: string | null
    paymentStatus?: string | null
    codTracking?: { status?: string | null } | null
  }
  day: string
  utr: string
  crfId: string
  amount: number
  note: string | null
}

/** Marks the orders of a payout file as received, each with its own details. Returns the ids that were marked. */
export async function markCodReceivedFromPayout(receipts: PayoutReceipt[], input: { admin: string; batch: string }): Promise<Set<string>> {
  const now = new Date()
  await Order.bulkWrite(
    receipts.map(({ order, day, utr, crfId, amount, note }) => {
      const from = order.codTracking?.status ?? null
      return {
        updateOne: {
          filter: {
            _id: order._id,
            "codTracking.status": from,
            totalAmount: order.totalAmount,
            orderStatus: order.orderStatus ?? null,
            shippingStatus: order.shippingStatus ?? null,
            paymentStatus: order.paymentStatus ?? null,
            createdAt: { $lt: indiaDayStart(addDays(day, 1)) },
            $and: [COD_ORDER_FILTER],
          },
          update: receivedUpdate(from, { ...input, receivedOn: indiaDayStart(day), reference: utr, now, payout: { crfId, amount, note } }),
        },
      }
    }) as any,
    { ordered: false }
  )
  const marked = await Order.find({ _id: { $in: receipts.map((r) => r.order._id) }, "codTracking.batch": input.batch } as any).select("_id").lean()
  return new Set(marked.map((order: any) => String(order._id)))
}

/**
 * Takes back "received". The order goes to where it would be now: Shiprocket's
 * updates may have arrived while it was marked received. With `batch`, only
 * what that confirmation marked.
 */
export async function undoCodReceived(input: { orderIds: string[]; admin: string; batch?: string }): Promise<CodUpdateResult> {
  const { orderIds, admin, batch } = input
  const now = new Date()
  const before: any[] = await Order.find({
    _id: { $in: orderIds },
    "codTracking.status": "received",
    ...(batch && { "codTracking.batch": batch }),
  } as any)
    .select("codTracking.batch codTracking.receivedOn codTracking.reference")
    .lean()
  // Only the confirmation seen here is undone, not one made in the meantime
  const batches = [...new Set(before.map((order) => order.codTracking.batch))]

  const rules: { to: CodState; when: Record<string, unknown> }[] = [
    { to: "not_set", when: { "codTracking.receivedFrom": "not_set" } },
    { to: "returned", when: { shippingStatus: "rto_delivered" } },
    { to: "collected", when: { "codTracking.receivedFrom": "collected" } },
    { to: "returned", when: { $or: [{ orderStatus: "cancelled" }, { shippingStatus: { $in: RETURNED_SHIPPING } }] } },
    { to: "collected", when: { shippingStatus: "delivered" } },
    { to: "to_collect", when: {} },
  ]
  for (const { to, when } of rules) {
    await Order.updateMany(
      { _id: { $in: orderIds }, "codTracking.status": "received", "codTracking.batch": { $in: batches }, $and: [when] } as any,
      {
        ...(to === "not_set" ? {} : { $set: { "codTracking.status": to } }),
        $unset: {
          ...(to === "not_set" ? { "codTracking.status": 1 } : {}),
          "codTracking.receivedOn": 1,
          "codTracking.reference": 1,
          "codTracking.receivedBy": 1,
          "codTracking.receivedAt": 1,
          "codTracking.receivedFrom": 1,
          "codTracking.crfId": 1,
          "codTracking.receivedAmount": 1,
          "codTracking.receivedNote": 1,
          "codTracking.batch": 1,
        },
        $push: { "codTracking.history": { from: "received", to, at: now, by: admin } },
      } as any
    )
  }

  const undone = new Set(before.map((order) => String(order._id)))
  return report(
    orderIds,
    (order, state) => undone.has(String(order._id)) && state !== "received",
    (_order, state) => (state === "received" ? "Changed by someone else, try again" : "Not marked as received")
  )
}

async function report(
  orderIds: string[],
  wasUpdated: (order: any, state: CodState | null) => boolean,
  reasonFor: (order: any, state: CodState | null) => string
): Promise<CodUpdateResult> {
  const orders: any[] = await Order.find({ _id: { $in: orderIds } }).select(LIST_FIELDS).lean()
  const byId = new Map(orders.map((order) => [String(order._id), order]))
  const result: CodUpdateResult = { updated: [], skipped: [] }
  for (const id of orderIds) {
    const order = byId.get(id)
    const state = order ? codStateOf(order) : null
    if (order && wasUpdated(order, state)) {
      result.updated.push(id)
      continue
    }
    const reason = !order ? "Order not found" : state === null ? "Not a COD order" : reasonFor(order, state)
    result.skipped.push({ id, orderNumber: order?.orderNumber ?? null, reason })
  }
  return result
}
