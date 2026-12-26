import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import { Order } from "@/lib/models/order";
import { finalizeOrderCancellation } from "@/lib/orderCancellation";
import { applyShipmentStatus, mapShipmentStatus } from "@/lib/shipment-status";

/**
 * Shiprocket sends webhook POST requests whenever a shipment status changes.
 * Docs: https://apidocs.shiprocket.in/guides/webhooks/
 *
 * Setup (do this in Shiprocket dashboard):
 *   Settings → API → Webhooks
 *   URL: https://yourdomain.com/api/webhooks/shipment-updates   ← must match this route's actual path
 *   Token: the value of SHIPROCKET_WEBHOOK_SECRET. Shiprocket sends it in the
 *   x-api-key header (its default token type).
 *   Shiprocket only saves the URL if a test POST gets a 2xx answer, so a
 *   request with the right token but no known order still gets 200.
 *
 * Updates can arrive twice and out of order, and are never retried. The order
 * of the steps is enforced in lib/shipment-status.ts.
 */

// The order we sent to Shiprocket with our _id as order_id, else the one with
// Shiprocket's own id (sr_order_id), else the one with this AWB.
async function findOrder(body: any) {
  const orderId = String(body.order_id ?? "").trim();
  if (mongoose.isObjectIdOrHexString(orderId)) {
    const order = await Order.findById(orderId);
    if (order) return order;
  }

  const shiprocketId = Number(body.sr_order_id);
  if (Number.isInteger(shiprocketId) && shiprocketId > 0) {
    const order = await Order.findOne({
      $or: [
        { shiprocketLogisticsOrderId: shiprocketId },
        // On checkout orders this field is the checkout's id, a different id space
        { shiprocketOrderId: shiprocketId, paymentMethod: { $ne: "shiprocket_checkout" } },
      ],
    });
    if (order) return order;
  }

  const awb = String(body.awb ?? "").trim();
  return awb ? await Order.findOne({ awbCode: awb }) : null;
}

export async function POST(req: NextRequest) {
  const incomingSecret =
    req.headers.get("x-api-key") ?? req.headers.get("x-webhook-secret");

  if (!process.env.SHIPROCKET_WEBHOOK_SECRET || incomingSecret !== process.env.SHIPROCKET_WEBHOOK_SECRET) {
    console.warn("Shiprocket webhook: invalid or missing secret");
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  console.log("Shiprocket webhook received:", JSON.stringify(body));

  await connectDB();

  const awb = String(body?.awb ?? "").trim();
  const resolvedOrder: any = await findOrder(body ?? {});

  if (!resolvedOrder) {
    console.warn(`Shiprocket webhook: order not found (order_id=${body?.order_id}, sr_order_id=${body?.sr_order_id}, awb=${awb})`);
    return NextResponse.json({ received: true, matched: false });
  }

  // A parcel on its way back from the customer: its "delivered" is to us, and
  // its AWB isn't the order's
  if (Number(body.is_return) === 1) {
    return NextResponse.json({ received: true, matched: true, synced: "none" });
  }

  const mappedShippingStatus = mapShipmentStatus(body.current_status) ?? mapShipmentStatus(body.shipment_status);

  // A cancellation arriving after the parcel was delivered or came back is late
  const alreadyOver =
    resolvedOrder.orderStatus === "delivered" ||
    ["delivered", "rto_delivered"].includes(resolvedOrder.shippingStatus);
  if (mappedShippingStatus === "cancelled" && alreadyOver) {
    return NextResponse.json({ received: true, matched: true, synced: "none" });
  }

  // ── Cancellation: route through the shared cancel/refund/email flow ──
  if (mappedShippingStatus === "cancelled" && resolvedOrder.orderStatus !== "cancelled") {
    const alreadyHandledByUs =
      resolvedOrder.cancellation &&
      ["approved", "completed"].includes(resolvedOrder.cancellation.status)

    if (!alreadyHandledByUs) {
      resolvedOrder.cancellation = {
        status: "requested",
        type: "cancel",
        reason: resolvedOrder.cancellation?.reason || null,
        note: resolvedOrder.cancellation?.note || null,
        requestedAt: resolvedOrder.cancellation?.requestedAt || new Date(),
        processedAt: null,
        adminNote: resolvedOrder.cancellation?.adminNote || null,
      }
      await finalizeOrderCancellation(resolvedOrder, {
        reason: "cancelled directly in Shiprocket",
        skipShiprocketCancel: true, // already cancelled there — don't call the cancel API again
      })
      console.log(`Order ${resolvedOrder._id} cancellation synced from Shiprocket webhook`)
    }
    return NextResponse.json({ received: true, matched: true, synced: "cancellation" })
  }

  // ── Everything else ──
  if (awb && !resolvedOrder.awbCode) {
    await Order.updateOne(
      { _id: resolvedOrder._id, awbCode: { $in: [null, ""] } },
      { $set: { awbCode: awb, trackingUrl: `https://shiprocket.co/tracking/${awb}` } }
    );
  }

  if (body.courier_name && !resolvedOrder.courierName) {
    await Order.updateOne({ _id: resolvedOrder._id }, { $set: { courierName: body.courier_name } });
  }

  if (mappedShippingStatus && mappedShippingStatus !== "cancelled") {
    const moved = await applyShipmentStatus(resolvedOrder._id, mappedShippingStatus, "Shiprocket update");
    console.log(`Order ${resolvedOrder._id} shipment status ${mappedShippingStatus}: ${moved ? "saved" : "no change"}`);
  }

  return NextResponse.json({ received: true, matched: true });
}