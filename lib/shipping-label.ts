// lib/shipping-label.ts
//
// What the Shipping column in /admin/orders says. Display only.
import { isCodOrder, type CodOrderFields } from "@/lib/cod-status"

interface ShippingFields extends CodOrderFields {
  shiprocketOrderId?: number | null
  shiprocketLogisticsOrderId?: number | null
  awbCode?: string | null
}

// Same "has a shipment" rule as app/api/admin/orders/[id]/ship:
// shiprocket_checkout orders keep Shiprocket's checkout id in
// shiprocketOrderId, so only shiprocketLogisticsOrderId counts for them.
export function hasShiprocketShipment(order: ShippingFields): boolean {
  return order.paymentMethod === "shiprocket_checkout" ? !!order.shiprocketLogisticsOrderId : !!order.shiprocketOrderId
}

/** An order is "Shipped" once it has an AWB (a courier); before that it has only been sent to Shiprocket. */
export function shippingLabel(order: ShippingFields): "Shipped" | "Sent to Shiprocket" | "Processing…" | "Awaiting payment" {
  if (order.awbCode) return "Shipped"
  if (hasShiprocketShipment(order)) return "Sent to Shiprocket"
  return order.paymentStatus === "completed" || isCodOrder(order) ? "Processing…" : "Awaiting payment"
}
