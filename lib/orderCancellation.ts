import { cancelShiprocketOrder } from "@/lib/shiprocket"
import { refundCCAvenueOrder } from "@/lib/ccavenue"
import { sendEmail } from "@/lib/email"
import { releaseCancelledCod } from "@/lib/cod-tracking"
import { paymentTaken, UNPAID_COD_FILTER } from "@/lib/cod-status"
import { getOrderCancelledEmail } from "@/lib/email-templates"
import { isFastrrPlaceholderEmail } from "@/lib/fastrr-customers"
import { Order } from "@/lib/models/order"

interface FinalizeOptions {
  reason: string
  adminNote?: string | null
  /** true when Shiprocket already shows the shipment as cancelled — skip re-cancelling there */
  skipShiprocketCancel?: boolean
  /** What must still be true of the order at the moment it is cancelled */
  onlyIf?: Record<string, unknown>
}

/**
 * Single source of truth for "an order is now cancelled": cancels the
 * Shiprocket shipment (unless already cancelled there), attempts a CCAvenue
 * refund if eligible, and emails the customer. Used by the admin buttons, the
 * Shiprocket webhook and Sync, so every cancellation path behaves identically.
 *
 * The order is saved as cancelled first, in one conditional update. Only the
 * caller whose update went through does the rest, so however many arrive
 * together there is one cancellation, one refund request and one email. The
 * others get `cancelled: false` and must not do anything more.
 *
 * `order.cancellation` holds what to keep of the request (type, reason, note).
 */
export async function finalizeOrderCancellation(order: any, opts: FinalizeOptions) {
  const now = new Date()
  const request = order.cancellation
  const refundable =
    order.paymentMethod === "ccavenue" &&
    order.paymentStatus === "completed" &&
    !!order.ccavenueTrackingId
  const refundRefNo = refundable ? `${order._id}-${now.getTime()}` : null

  const before: any = await Order.findOneAndUpdate(
    {
      $and: [
        // paymentStatus: `refundable` was worked out from it
        { _id: order._id, orderStatus: { $ne: "cancelled" }, paymentStatus: order.paymentStatus ?? null },
        opts.onlyIf ?? {},
      ],
    } as any,
    {
      $set: {
        orderStatus: "cancelled",
        shippingStatus: "cancelled",
        cancellation: {
          status: "completed",
          type: request?.type || "cancel",
          reason: request?.reason || opts.reason,
          note: request?.note || null,
          requestedAt: request?.requestedAt || now,
          processedAt: now,
          adminNote: opts.adminNote || request?.adminNote || null,
          refund: {
            // Saved before the request is made, so an interrupted one shows
            status: refundable ? "initiated" : "not_applicable",
            amount: refundable ? order.totalAmount : null,
            initiatedAt: refundable ? now : null,
            refundRefNo,
            completedAt: null, failureReason: null, rawResponse: null,
          },
        },
      },
    } as any,
    { returnDocument: "before" }
  )
  if (!before) return { cancelled: false, refundInitiated: false }

  // shiprocketOrderId holds a DIFFERENT Shiprocket product's id (the
  // checkout/fastrr order id) for shiprocket_checkout orders — the real
  // logistics/shipment order lives in shiprocketLogisticsOrderId for those.
  // See lib/models/order.ts for the full explanation.
  const logisticsId = before.shiprocketLogisticsOrderId || before.shiprocketOrderId
  if (!opts.skipShiprocketCancel && logisticsId) {
    try {
      await cancelShiprocketOrder(logisticsId)
    } catch (err) {
      console.error(`Shiprocket cancel failed for order ${order._id}:`, err)
    }
  }

  const refundInitiated = refundRefNo ? await requestRefund(order, refundRefNo) : false

  await releaseCancelledCod(order._id, `Order cancelled (${opts.reason})`)

  const email = before.guestEmail || before.shippingAddress?.email
  const name = before.guestName || before.shippingAddress?.name || "Customer"
  // Not to Shiprocket's <phone>@fastrr.com placeholder — nobody reads it.
  if (email && !isFastrrPlaceholderEmail(email)) {
    try {
      await sendEmail({
        to: email,
        ...getOrderCancelledEmail({
          customerName: name,
          orderNumber: before.orderNumber,
          totalAmount: before.totalAmount,
          reason: opts.reason,
          refundInitiated,
          paid: paymentTaken(before),
        }),
      })
    } catch (err) {
      console.error(`Failed to send cancellation email for order ${order._id}:`, err)
    }
  }

  return { cancelled: true, refundInitiated }
}

/** Asks CCAvenue once and saves the answer. Never throws: the order is already cancelled. */
async function requestRefund(order: any, refundRefNo: string): Promise<boolean> {
  let saved: Record<string, unknown>
  let success = false
  try {
    const result = await refundCCAvenueOrder({
      referenceNo: order.ccavenueTrackingId,
      refundAmount: order.totalAmount,
      refundRefNo,
    })
    success = result.success
    saved = success
      ? { "cancellation.refund.status": "success", "cancellation.refund.completedAt": new Date(), paymentStatus: "refunded" }
      : { "cancellation.refund.status": "failed", "cancellation.refund.failureReason": result.errorDesc || "Refund failed" }
    saved["cancellation.refund.rawResponse"] = result.raw
    if (!success) console.error(`CCAvenue refund failed for order ${order._id}:`, result.errorDesc, result.raw)
  } catch (err: any) {
    saved = { "cancellation.refund.status": "failed", "cancellation.refund.failureReason": err.message }
    console.error(`CCAvenue refund threw for order ${order._id}:`, err)
  }
  try {
    await Order.updateOne({ _id: order._id }, { $set: saved })
  } catch (err) {
    console.error(`CCAvenue refund ${refundRefNo} ${success ? "succeeded" : "failed"}, but saving that on the order failed:`, err)
  }
  return success
}

// A cancellation arriving after the parcel was delivered or came back is late,
// and one already approved or completed here is ours to finish.
const STILL_OPEN = {
  orderStatus: { $nin: ["cancelled", "delivered"] },
  shippingStatus: { $nin: ["delivered", "rto_delivered"] },
  "cancellation.status": { $nin: ["approved", "completed"] },
}

const NOTHING_DONE =
  "Nothing was cancelled, refunded or emailed here. Check it in Shiprocket, then cancel it here by hand if that is right."
export const PAID_CANCEL_NOTE = `Shiprocket cancelled this order, but the customer has already paid. ${NOTHING_DONE}`
export const NOT_COD_CANCEL_NOTE = `Shiprocket cancelled this order, but it is not recorded as cash on delivery. ${NOTHING_DONE}`

/**
 * Shiprocket says the order itself (not just a shipment) is cancelled, found
 * by the webhook or by Sync. Only an unpaid COD order is cancelled for it.
 * Any other order is flagged once for an admin to decide.
 */
export async function cancelFromShiprocket(orderId: unknown): Promise<"cancelled" | "needs_review" | "none"> {
  const order: any = await Order.findById(orderId)
  if (!order) return "none"

  if (order.cancellation) order.cancellation.type = "cancel" // no longer a return request
  const { cancelled } = await finalizeOrderCancellation(order, {
    reason: "cancelled directly in Shiprocket",
    skipShiprocketCancel: true,
    onlyIf: { $and: [STILL_OPEN, UNPAID_COD_FILTER] },
  })
  if (cancelled) return "cancelled"

  const flagged = await Order.updateOne(
    { _id: orderId, ...STILL_OPEN } as any,
    {
      $set: { needsReview: true },
      $addToSet: { reviewNotes: paymentTaken(order) === "yes" ? PAID_CANCEL_NOTE : NOT_COD_CANCEL_NOTE },
    } as any
  )
  return flagged.matchedCount ? "needs_review" : "none"
}
