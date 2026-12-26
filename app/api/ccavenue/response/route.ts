// app/api/ccavenue/response/route.ts
/**
 * CCAvenue redirects the browser here (via POST) after payment, with an
 * `encResp` field containing the encrypted transaction result.
 *
 * This route:
 *   1. Decrypts encResp
 *   2. Verifies order_status
 *   3. Cross-checks the paid amount against the order's real totalAmount
 *   4. Updates the Order in MongoDB (order was already created as "pending"
 *      by /api/orders before redirecting to CCAvenue)
 *   5. Sends confirmation emails on success
 *   6. Redirects the browser to /order-success/[id] or /checkout?error=...
 */

import { NextRequest, NextResponse } from "next/server";
import { decrypt, parseCCAvenueResponse } from "@/lib/ccavenue";
import { connectDB } from "@/lib/db";
import { Order } from "@/lib/models/order";
import { sendEmail, getOrderConfirmationEmail, getAdminOrderNotificationEmail, getPaymentFailedEmail } from "@/lib/email";
import { orderSummaryFields } from "@/lib/email-templates";
import "@/lib/models/product";
import { autoCreateShiprocketOrder } from "@/lib/shiprocket";
import { sendCapiPurchaseEvent, getRequestMeta } from "@/lib/meta-capi";
import { markCartConverted } from "@/lib/cart-server";
import { redeemCoupon } from "@/lib/coupon-server";
import { sendOrderConfirmationWhatsApp } from "@/lib/whatsapp-order";

export async function POST(req: NextRequest) {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

  try {
    const formData = await req.formData();
    const encResp = formData.get("encResp") as string | null;

    if (!encResp) {
      return NextResponse.redirect(`${siteUrl}/checkout?error=missing_response`, 303);
    }

    const decrypted = decrypt(encResp);
    const data = parseCCAvenueResponse(decrypted);

    console.log("CCAvenue response:", JSON.stringify(data));

    const { order_id, order_status, tracking_id, bank_ref_no, failure_message, amount } = data;

    await connectDB();

    if (order_status === "Success") {
      const existingOrder = await Order.findById(order_id);
      if (!existingOrder) {
        return NextResponse.redirect(`${siteUrl}/checkout?error=order_not_found`, 303);
      }

      const paidAmount = parseFloat(amount);
      if (Math.abs(paidAmount - existingOrder.totalAmount) > 0.01) {
        console.error(
          `CCAvenue amount mismatch: order ${order_id} expected ${existingOrder.totalAmount}, got ${paidAmount}`
        );
       return NextResponse.redirect(`${siteUrl}/checkout?error=amount_mismatch`, 303);
      }

      const updatedOrder = await Order.findByIdAndUpdate(
        order_id,
        {
          paymentStatus: "completed",
          orderStatus: "processing",
          ccavenueTrackingId: tracking_id,
          ccavenueBankRefNo: bank_ref_no,
        },
        { returnDocument: "after" }
      );

      if (updatedOrder) {
        // Redeem now that payment is confirmed. The coupon itself was
        // already validated and the discount already baked into
        // existingOrder.totalAmount back at order-creation time
        // (app/api/orders/route.ts) — unlike Razorpay's verify-payment
        // route, there's no re-validation to do here and no Option-3-style
        // discrepancy handling needed: CCAvenue's order is created (and its
        // coupon validated) BEFORE any redirect to CCAvenue happens, so a
        // stale coupon is already caught there, before money moves — this
        // callback only ever fires after that already-settled amount is
        // paid. If the atomic redeem loses a race (last-use redeemed by
        // someone else in the same instant), don't fail this response —
        // payment is already captured by CCAvenue and the order already
        // exists; just log it, same as the Razorpay success path.
        if ((updatedOrder as any).couponCode) {
          const redeemResult = await redeemCoupon((updatedOrder as any).couponCode);
          if (!redeemResult.success) {
            console.error(
              `[ccavenue/response] redeemCoupon lost the race for ${(updatedOrder as any).couponCode} on order ${updatedOrder._id}: ${redeemResult.error}`
            );
          }
        }

        // Payment is confirmed now — this is the only point a CCAvenue cart
        // should convert. We deliberately don't re-resolve cart identity
        // from cookies here: CCAvenue posts back to this route as a
        // cross-site redirect, where a SameSite=Lax cookie isn't guaranteed
        // to travel. The cartId snapshot taken at order-creation time
        // (app/api/orders/route.ts) sidesteps that entirely.
        await markCartConverted((updatedOrder as any).cartId, updatedOrder._id, (updatedOrder as any).items);

        await autoCreateShiprocketOrder(order_id);

        // Not awaited — it never throws, and ScaleChat must not hold up the
        // redirect. Sends once per order, so a repeated callback is harmless.
        void sendOrderConfirmationWhatsApp(updatedOrder._id);

        try {
          const populatedOrder = await Order.findById(updatedOrder._id)
            .populate("items.product")
            .lean();

          if (populatedOrder) {
            const recipientEmail =
              (populatedOrder as any).guestEmail ??
              (populatedOrder as any).shippingAddress?.email ??
              "";
            const recipientName =
              (populatedOrder as any).guestName ??
              (populatedOrder as any).shippingAddress?.name ??
              "Customer";

            const itemsData = (populatedOrder as any).items.map((item: any) => ({
              name: item.product?.name || "Product",
              quantity: item.quantity,
              price: item.price,
              selectedSize: item.selectedSize,
            }));

            const orderDate = new Date((populatedOrder as any).createdAt).toLocaleDateString(
              "en-IN",
              { year: "numeric", month: "long", day: "numeric" }
            );

            const shippingAddr = (populatedOrder as any).shippingAddress ?? {};
            const { clientIp, userAgent, fbp, fbc, eventSourceUrl } = getRequestMeta(req);
            sendCapiPurchaseEvent({
              eventId: (populatedOrder as any)._id.toString(),
              value: (populatedOrder as any).totalAmount,
              contents: (populatedOrder as any).items
                .filter((item: any) => item.product)
                .map((item: any) => ({
                  id: (item.product._id ?? item.product).toString(),
                  quantity: item.quantity,
                  item_price: item.price,
                })),
              eventSourceUrl,
              user: {
                email: recipientEmail || undefined,
                phone: shippingAddr.phone,
                fullName: recipientName,
                city: shippingAddr.city,
                state: shippingAddr.state,
                zip: shippingAddr.zipCode,
                country: shippingAddr.country,
                clientIp,
                userAgent,
                fbp,
                fbc,
              },
            }).catch((err) => console.error("[meta-capi] CCAvenue purchase event failed:", err));

            const confirmationEmail = getOrderConfirmationEmail({
              orderId: (populatedOrder as any).orderNumber,
              customerName: recipientName,
              items: itemsData,
              total: (populatedOrder as any).totalAmount,
              orderDate,
              paymentStatus: (populatedOrder as any).paymentStatus,
              ...orderSummaryFields(populatedOrder),
            });

            if (recipientEmail) {
              await sendEmail({
                to: recipientEmail,
                ...confirmationEmail,
              });
            }

            const adminEmailHtml = getAdminOrderNotificationEmail({
              // Shipping, COD charge and discount; the explicit fields below take precedence.
              ...orderSummaryFields(populatedOrder),
              customerName: recipientName,
              customerEmail: recipientEmail,
              customerPhone: (populatedOrder as any).shippingAddress?.phone || "N/A",
              orderId: (populatedOrder as any).orderNumber,
              items: itemsData,
              totalAmount: (populatedOrder as any).totalAmount,
              paymentStatus: "completed",
              paymentMethod: "ccavenue",
              shippingAddress: (populatedOrder as any).shippingAddress,
              orderDate,
            });

            await sendEmail({
              to: process.env.GMAIL_EMAIL || "nezalsoaps@gmail.com",
              subject: `🚨 NEW ORDER - ${(populatedOrder as any).orderNumber}`,
              html: adminEmailHtml,
            });
          }
        } catch (emailError) {
          console.error("Failed to send CCAvenue order emails:", emailError);
        }
      }

      return NextResponse.redirect(`${siteUrl}/order-success/${order_id}`, 303);
    } else {
      // Aborted, Failure, Invalid, etc.
      const updatedOrder = await Order.findByIdAndUpdate(
        order_id,
        { paymentStatus: "failed" },
        { returnDocument: "after" }
      ).catch(() => null);

      if (updatedOrder) {
        try {
          const recipientEmail =
            (updatedOrder as any).guestEmail ??
            (updatedOrder as any).shippingAddress?.email ??
            "";
          const recipientName =
            (updatedOrder as any).guestName ??
            (updatedOrder as any).shippingAddress?.name ??
            "Customer";

          if (recipientEmail) {
            const failedEmail = getPaymentFailedEmail({
              customerName: recipientName,
              orderId: (updatedOrder as any).orderNumber,
              totalAmount: (updatedOrder as any).totalAmount,
              reason: failure_message || order_status,
            });

            await sendEmail({
              to: recipientEmail,
              ...failedEmail,
            });
          }
        } catch (emailError) {
          console.error("Failed to send CCAvenue payment-failed email:", emailError);
        }
      }

      const reason = encodeURIComponent(failure_message || order_status || "payment_failed");
      return NextResponse.redirect(`${siteUrl}/checkout?error=${reason}`, 303);
    }
  } catch (err: any) {
  console.error("CCAvenue response error:", err.message);
  return NextResponse.redirect(`${siteUrl}/checkout?error=processing_error`, 303);
}
}