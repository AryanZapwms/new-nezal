import { connectDB } from "@/lib/db"
import { Order } from "@/lib/models/order"
import { User } from "@/lib/models/user"
import { getServerSession } from "next-auth"
import { type NextRequest, NextResponse } from "next/server"
import { cancelShiprocketOrder } from "@/lib/shiprocket"
import { releaseCancelledCod } from "@/lib/cod-tracking"
import { isOrderOwnedBy, withoutInternalOrderFields } from "@/lib/order-access"
import mongoose from "mongoose"

const VALID_REASONS = [
  "Changed my mind",
  "Ordered by mistake",
  "Found a better price elsewhere",
  "Delivery taking too long",
  "Product is defective/damaged",
  "Other",
]

const SHIPPED = ["shipped", "out_for_delivery", "delivered", "rto_initiated", "rto_delivered"]

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params
    const session = await getServerSession()
    if (!session?.user?.email) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    await connectDB()
    const user = await User.findOne({ email: session.user.email })
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 })

    const { reason, note } = await request.json()
    if (!reason || !VALID_REASONS.includes(reason)) {
      return NextResponse.json({ error: "Please select a valid reason" }, { status: 400 })
    }

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 })
    }
    const order = await Order.findById(id)
    if (!order || !isOrderOwnedBy(order as any, user)) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 })
    }

    if (order.orderStatus === "cancelled") {
      return NextResponse.json({ error: "This order is already cancelled" }, { status: 400 })
    }
    if (["requested", "approved", "completed"].includes(order.cancellation?.status)) {
      return NextResponse.json({ error: "A request is already in progress for this order" }, { status: 400 })
    }

    const isShipped = Boolean(order.awbCode) || SHIPPED.includes(order.shippingStatus)

    if (!isShipped) {
      // Saved first, and only if nothing changed since it was read: Shiprocket
      // reports our own cancel back at once, and must find it already done.
      const cancelled = await Order.findOneAndUpdate(
        {
          _id: order._id,
          orderStatus: { $ne: "cancelled" },
          awbCode: { $in: [null, ""] },
          shippingStatus: { $nin: SHIPPED },
          "cancellation.status": { $nin: ["requested", "approved", "completed"] },
        } as any,
        {
          $set: {
            orderStatus: "cancelled",
            shippingStatus: "cancelled",
            cancellation: {
              status: "completed",
              type: "cancel",
              reason,
              note: note || null,
              requestedAt: new Date(),
              processedAt: new Date(),
              adminNote: null,
            },
          },
        } as any,
        { returnDocument: "after" }
      )
      if (!cancelled) {
        return NextResponse.json({ error: "This order has just changed. Please refresh the page and try again." }, { status: 409 })
      }

      // shiprocketOrderId holds a DIFFERENT Shiprocket product's id (the
      // checkout/fastrr order id) for shiprocket_checkout orders — the real
      // logistics/shipment order lives in shiprocketLogisticsOrderId for
      // those. See lib/models/order.ts for the full explanation.
      const logisticsId = order.shiprocketLogisticsOrderId || order.shiprocketOrderId
      if (logisticsId) {
        try {
          await cancelShiprocketOrder(logisticsId)
        } catch (err) {
          console.error(`Shiprocket cancel failed for order ${order._id}:`, err)
        }
      }
      await releaseCancelledCod(order._id, "Cancelled by the customer")
      return NextResponse.json({ success: true, type: "cancel", order: withoutInternalOrderFields(cancelled.toJSON()) })
    }

    order.cancellation = {
      status: "requested",
      type: "return",
      reason,
      note: note || null,
      requestedAt: new Date(),
      processedAt: null,
      adminNote: null,
    }
    await order.save()
    // Stripped from the response, not the query: this document is saved above
    return NextResponse.json({ success: true, type: "return", order: withoutInternalOrderFields(order.toJSON()) })
  } catch (error) {
    console.error("Error processing cancellation request:", error)
    return NextResponse.json({ error: "Failed to process request" }, { status: 500 })
  }
}