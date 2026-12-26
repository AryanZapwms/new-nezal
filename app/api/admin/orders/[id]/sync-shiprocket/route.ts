import { NextRequest, NextResponse } from "next/server"
import { isAdmin } from "@/lib/admin-check"
import { connectDB } from "@/lib/db"
import { Order } from "@/lib/models/order"
import { getShiprocketOrderStatus } from "@/lib/shiprocket"
import { finalizeOrderCancellation } from "@/lib/orderCancellation"
import { applyShipmentStatus, mapShipmentStatus } from "@/lib/shipment-status"

const CANCELLED_STATUSES = ["CANCELLED", "CANCELED"]

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  await connectDB()
  const order: any = await Order.findById(id)
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 })
  // shiprocketOrderId holds a DIFFERENT Shiprocket product's id (the
  // checkout/fastrr order id) for shiprocket_checkout orders — the real
  // logistics/shipment order lives in shiprocketLogisticsOrderId for those.
  // See lib/models/order.ts for the full explanation.
  // Never fall back to shiprocketOrderId for those: it's the fastrr checkout
  // id, which the logistics API answers with "404 record not found".
  const logisticsId =
    order.paymentMethod === "shiprocket_checkout"
      ? order.shiprocketLogisticsOrderId
      : order.shiprocketLogisticsOrderId || order.shiprocketOrderId
  if (!logisticsId) {
    return NextResponse.json({ error: "No Shiprocket logistics shipment linked yet" }, { status: 400 })
  }

  let remote: Awaited<ReturnType<typeof getShiprocketOrderStatus>>
  try {
    remote = await getShiprocketOrderStatus(logisticsId)
  } catch (err) {
    console.error(`Shiprocket status sync failed for order ${order._id} (logistics id ${logisticsId}):`, err)
    return NextResponse.json({ error: "Shiprocket status fetch failed", logisticsId }, { status: 502 })
  }
  console.log(`Shiprocket status for order ${order._id}:`, JSON.stringify(remote.raw))

  if (CANCELLED_STATUSES.includes(remote.status) && order.cancellation?.status !== "completed") {
  order.cancellation = {
    status: "requested",
    type: "cancel",
    reason: order.cancellation?.reason || null,
    note: order.cancellation?.note || null,
    requestedAt: order.cancellation?.requestedAt || new Date(),
    processedAt: null,
    adminNote: order.cancellation?.adminNote || null,
  }
  await finalizeOrderCancellation(order, {
    reason: "cancelled directly in Shiprocket",
    skipShiprocketCancel: true,
  })
  return NextResponse.json({ success: true, synced: "cancellation", order })
}

  // Delivered or returned: saved here too, in case the webhook never told us
  const status = mapShipmentStatus(remote.status)
  if (status && status !== "cancelled") {
    const moved = await applyShipmentStatus(order._id, status, "Shiprocket (Sync)")
    if (moved) {
      const updated = await Order.findById(order._id)
      return NextResponse.json({ success: true, synced: status, currentStatus: remote.status, order: updated })
    }
  }

  return NextResponse.json({ success: true, synced: "no_change", currentStatus: remote.status, order })
}