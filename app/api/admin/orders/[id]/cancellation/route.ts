// app/api/admin/orders/[id]/cancellation/route.ts
import { NextRequest, NextResponse } from "next/server"
import { isAdmin } from "@/lib/admin-check"
import { connectDB } from "@/lib/db"
import { Order } from "@/lib/models/order"
import { finalizeOrderCancellation } from "@/lib/orderCancellation"

// Someone else (Shiprocket, another admin or the customer) got there first
async function changedMeanwhile(id: string) {
  const now: any = await Order.findById(id).select("orderStatus").lean()
  return NextResponse.json(
    { error: now?.orderStatus === "cancelled" ? "Order is already cancelled" : "The order just changed. Refresh and try again." },
    { status: 409 }
  )
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const { action, adminNote } = await req.json()

  await connectDB()
  const order = await Order.findById(id)
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 })

  if (action !== "admin_cancel" && (!order.cancellation || order.cancellation.status === "none")) {
    return NextResponse.json({ error: "No request on this order" }, { status: 400 })
  }

  if (action === "admin_cancel") {
    if (order.orderStatus === "cancelled") {
      return NextResponse.json({ error: "Order is already cancelled" }, { status: 400 })
    }
    if (order.orderStatus === "delivered") {
      return NextResponse.json({ error: "Delivered orders can't be cancelled this way" }, { status: 400 })
    }
    order.cancellation = {
      status: "requested", // finalizeOrderCancellation saves it as "completed"
      type: "cancel",
      reason: "Cancelled by admin",
      note: order.cancellation?.note || null,
      requestedAt: order.cancellation?.requestedAt || new Date(),
      processedAt: null,
      adminNote: adminNote || null,
    }
    const { cancelled } = await finalizeOrderCancellation(order, {
      reason: "cancelled by our team",
      adminNote,
      onlyIf: { orderStatus: { $ne: "delivered" } },
    })
    if (!cancelled) return changedMeanwhile(id)
    return NextResponse.json({ success: true, order: await Order.findById(id) })

  } else if (action === "approve") {
    order.cancellation.status = "approved"
    order.cancellation.processedAt = new Date()
    order.cancellation.adminNote = adminNote || null
    await order.save()
    return NextResponse.json({ success: true, order })

  } else if (action === "reject") {
    order.cancellation.status = "rejected"
    order.cancellation.processedAt = new Date()
    order.cancellation.adminNote = adminNote || null
    await order.save()
    return NextResponse.json({ success: true, order })

  } else if (action === "complete") {
    const { cancelled } = await finalizeOrderCancellation(order, { reason: order.cancellation.reason || "return completed", adminNote })
    if (!cancelled) return changedMeanwhile(id)
    return NextResponse.json({ success: true, order: await Order.findById(id) })

  } else {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 })
  }
}