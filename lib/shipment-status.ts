// lib/shipment-status.ts
//
// One way to apply a status that Shiprocket reports, used by the shipment
// webhook and by "Sync" in /admin/orders. Shiprocket says updates can arrive
// twice and out of order (https://apidocs.shiprocket.in/guides/webhooks/), so
// each step only happens from an earlier one.
import { Order } from "@/lib/models/order"
import { isCodOrder } from "@/lib/cod-status"
import { markCodCollected, markCodReturned } from "@/lib/cod-tracking"

const STATUS_MAP: Record<string, string> = {
  "NEW": "processing",
  "PICKUP SCHEDULED": "processing",
  "PICKED UP": "shipped",
  "SHIPPED": "shipped",
  "IN TRANSIT": "shipped",
  "OUT FOR DELIVERY": "out_for_delivery",
  "DELIVERED": "delivered",
  "RTO INITIATED": "rto_initiated",
  "RTO IN TRANSIT": "rto_initiated",
  "RTO DELIVERED": "rto_delivered",
  "CANCELLED": "cancelled",
  "CANCELED": "cancelled",
}

/** Our shipping status for Shiprocket's label, or null if it isn't one we follow. */
export function mapShipmentStatus(label: unknown): string | null {
  return STATUS_MAP[String(label ?? "").trim().toUpperCase().replace(/[\s_-]+/g, " ")] ?? null
}

// The shipping statuses each one may follow (null: orders without the field)
const BEFORE_PICKUP = [null, "not_shipped", "needs_attention"]
const ON_THE_WAY = [...BEFORE_PICKUP, "processing", "shipped", "out_for_delivery"]
const MAY_FOLLOW: Record<string, (string | null)[]> = {
  processing: BEFORE_PICKUP,
  shipped: [...BEFORE_PICKUP, "processing"],
  out_for_delivery: [...BEFORE_PICKUP, "processing", "shipped"],
  delivered: ON_THE_WAY,
  rto_initiated: ON_THE_WAY,
  // The parcel is back with us, so an earlier "delivered" was wrong
  rto_delivered: [...ON_THE_WAY, "rto_initiated", "delivered"],
}

const ORDER_STATUS: Record<string, { to: string; from: string[] }> = {
  shipped: { to: "shipped", from: ["pending", "processing"] },
  out_for_delivery: { to: "shipped", from: ["pending", "processing"] },
  delivered: { to: "delivered", from: ["pending", "processing", "shipped"] },
}

const LATE_DELIVERY_NOTE =
  "Shiprocket reported this COD order as delivered after it was returned or cancelled. Check with Shiprocket whether the cash was collected."

/**
 * Applies a status from mapShipmentStatus. Not for "cancelled", which goes
 * through finalizeOrderCancellation. Returns whether the order moved.
 */
export async function applyShipmentStatus(orderId: unknown, status: string, by: string): Promise<boolean> {
  const mayFollow = MAY_FOLLOW[status]
  if (!mayFollow) return false

  const moved = await Order.updateOne(
    { _id: orderId, shippingStatus: { $in: mayFollow }, orderStatus: { $ne: "cancelled" } } as any,
    { $set: { shippingStatus: status } }
  )

  // From here on, only if the order is now at this status: a repeated update
  // may finish what an interrupted one started, a late one changes nothing.
  const step = ORDER_STATUS[status]
  if (step) {
    await Order.updateOne(
      { _id: orderId, shippingStatus: status, orderStatus: { $in: step.from } } as any,
      { $set: { orderStatus: step.to } }
    )
  }
  if (status === "delivered") {
    await markCodCollected(orderId, by)
    const order: any = await Order.findById(orderId).lean()
    if (order && isCodOrder(order) && order.shippingStatus !== "delivered") {
      await Order.updateOne(
        { _id: orderId, reviewNotes: { $ne: LATE_DELIVERY_NOTE } } as any,
        { $set: { needsReview: true }, $push: { reviewNotes: LATE_DELIVERY_NOTE } } as any
      )
    }
  } else if (status === "rto_initiated" || status === "rto_delivered") {
    await markCodReturned(orderId, by)
  }
  return moved.modifiedCount === 1
}
