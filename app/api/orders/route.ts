// app/api/orders/route.ts
import { connectDB } from "@/lib/db";
import { Order } from "@/lib/models/order";
import { User } from "@/lib/models/user";
import { getServerSession } from "next-auth";
import { type NextRequest, NextResponse } from "next/server";
import { sendEmail, getOrderConfirmationEmail, getAdminOrderNotificationEmail } from "@/lib/email";
import { orderSummaryFields } from "@/lib/email-templates";
import "@/lib/models/product"
import "@/lib/models/user"
import { Product } from "@/lib/models/product";
import { autoCreateShiprocketOrder } from "@/lib/shiprocket";
import { sendCapiPurchaseEvent, getRequestMeta } from "@/lib/meta-capi";
import { syncUserContactFromOrder } from "@/lib/syncUserContact";
import { sendOrderConfirmationWhatsApp } from "@/lib/whatsapp-order";
import { CART_TOKEN_COOKIE, addCartRef, getOrCreateActiveCart, markCartConverted, parseCartRef, setCartTokenCookie, type CartIdentity } from "@/lib/cart-server";
import { getActiveFlashSaleMap } from "@/lib/flashSale";
import { resolveCurrentPrice } from "@/lib/pricing";
import { isHiddenSize } from "@/lib/product-packs";
import { newCodTracking } from "@/lib/cod-status";
import { validateCouponServerSide, redeemCoupon } from "@/lib/coupon-server";
import { CUSTOMER_ORDER_PROJECTION, ownedOrdersFilter } from "@/lib/order-access";

// Strips spaces/dashes/parens/country-code prefixes and returns a clean
// 10-digit Indian mobile number, or "" if it can't be normalized to one.
// This is what caused the recurring Shiprocket 422 "billing_phone must be
// 10 digits" errors — the raw input (e.g. "96228 40139") was being saved
// and forwarded to Shiprocket verbatim, space and all.
function sanitizePhone(raw: string | undefined | null): string {
  if (!raw) return "";
  let digits = String(raw).replace(/\D/g, ""); // strip spaces, +, -, (), etc.
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return digits.length === 10 ? digits : "";
}

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession();
    const body = await request.json();
      


    const { items, shippingAddress, totalAmount, paymentMethod, shippingAmount, codCharge, shippingBreakdown, couponCode } = body;



    await connectDB();

    let user = null;

    if (session?.user?.email) {
      // ── Logged-in path (unchanged) ──
      user = await User.findOne({ email: session.user.email });
      if (!user) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }
    } else {
      // ── Guest path ──
      if (!shippingAddress?.email) {
        return NextResponse.json(
          { error: "Email is required to place an order" },
          { status: 400 }
        );
      }
    }

    // Reject bad phone numbers at checkout instead of letting them silently
    // fail later at Shiprocket (or worse, retry forever in the abandoned
    // payments cron). Do this before any DB writes.
    const cleanPhone = sanitizePhone(shippingAddress?.phone);
    if (!cleanPhone) {
      return NextResponse.json(
        { error: "Please enter a valid 10-digit phone number." },
        { status: 400 }
      );
    }

    let computedTotal = 0;
    let totalTaxableValue = 0;
    let totalGstAmount = 0;
    const verifiedItems = [];

    const flashSaleMap = await getActiveFlashSaleMap();

      for (const item of items) {
  const product = await Product.findById(item.product);
  if (!product) {
    return NextResponse.json({ error: `Product not found: ${item.product}` }, { status: 400 });
  }

  // Resolve price + stock from the selected size variant if one was chosen,
  // and — either way — apply whichever sale (flash, direct, or collection)
  // is currently active, the same way the storefront prices the item (see
  // lib/pricing.ts). Falling back to the base product.price/stock silently,
  // or only honoring a size's own manual discountPrice, was the bug: the
  // customer could be charged more at checkout than they saw on every page
  // leading up to it.
  let realPrice: number;
  let availableStock: number;

  if (item.selectedSize?.size) {
    const matchedSize = product.sizes?.find(
      (s: any) =>
        s.size === item.selectedSize.size &&
        (item.selectedSize.sku ? s.sku === item.selectedSize.sku : true)
    );

    if (!matchedSize || isHiddenSize(matchedSize)) {
      return NextResponse.json(
        { error: `Selected size "${item.selectedSize.size}" is no longer available for ${product.name}` },
        { status: 400 }
      );
    }

    const resolved = resolveCurrentPrice(product, flashSaleMap, matchedSize);
    realPrice = resolved.discountPrice ?? resolved.price;
    availableStock = matchedSize.stock;
  } else {
    const resolved = resolveCurrentPrice(product, flashSaleMap, null);
    realPrice = resolved.discountPrice ?? resolved.price;
    availableStock = product.stock;
  }

  if (availableStock < item.quantity) {
    return NextResponse.json({ error: `Insufficient stock for ${product.name}` }, { status: 400 });
  }

  const gstPercent = product.gstPercent ?? 0;

  const lineTotal = realPrice * item.quantity;
  const lineTaxableValue = gstPercent > 0 ? lineTotal / (1 + gstPercent / 100) : lineTotal;
  const lineGstAmount = lineTotal - lineTaxableValue;

  computedTotal += lineTotal;
  totalTaxableValue += lineTaxableValue;
  totalGstAmount += lineGstAmount;

  verifiedItems.push({
    product: product._id,
    quantity: item.quantity,
    price: realPrice,
    gstPercent,
    taxableValue: Math.round(lineTaxableValue * 100) / 100,
    gstAmount: Math.round(lineGstAmount * 100) / 100,
    selectedSize: item.selectedSize,
  });
}

const realShipping = shippingAmount ?? 0;
const realCodCharge = paymentMethod === "cod" ? (codCharge ?? 0) : 0;

// Coupon: re-validate server-side against the just-verified item subtotal —
// never trust discountAmount/totalAmount echoed back by the client (see
// lib/coupon-server.ts). Mirrors app/checkout/page.tsx's own ordering: the
// discount comes off the product subtotal only, before shipping/COD
// surcharge are added on top.
let verifiedCouponCode: string | null = null;
let verifiedDiscountAmount = 0;

if (couponCode) {
  const couponResult = await validateCouponServerSide(couponCode, computedTotal);
  if (!couponResult.valid) {
    return NextResponse.json(
      { error: couponResult.error || "This coupon is no longer valid." },
      { status: 400 }
    );
  }
  verifiedCouponCode = couponResult.coupon.code;
  verifiedDiscountAmount = couponResult.discountAmount ?? 0;

  // COD is treated as a confirmed purchase immediately (see the
  // markCartConverted call below), so redeem the coupon use right here,
  // before the order is created — if the atomic redeem loses a race
  // (someone else just took the last use), fail before any DB write
  // instead of creating an order we'd then have to unwind. CCAvenue and
  // Razorpay redeem later, only once payment is actually confirmed (see
  // their respective routes) — an abandoned or failed payment must not
  // burn a single-use code.
  if (paymentMethod === "cod") {
    const redeemResult = await redeemCoupon(verifiedCouponCode);
    if (!redeemResult.success) {
      return NextResponse.json(
        { error: redeemResult.error || "This coupon could not be redeemed." },
        { status: 409 }
      );
    }
  }
}

const discountedItemsTotal = Math.max(0, computedTotal - verifiedDiscountAmount);
const realTotal = discountedItemsTotal + realShipping + realCodCharge;

// fallback if the checkout page doesn't send a breakdown (e.g. old cached client bundle)
const realShippingBreakdown = shippingBreakdown ?? {
  baseCourierRate: Math.max(realShipping - 8, 0),
  smartOrderFee: 5,
  rateDriftBuffer: 3,
  courierNameQuoted: null,
};

    const orderNumber = `ORD-${Date.now()}`;

    const mappedAddress = {
      name: shippingAddress.name,
      phone: cleanPhone,
      street: shippingAddress.street,
      address: shippingAddress.street,
      city: shippingAddress.city,
      state: shippingAddress.state,
      zipCode: shippingAddress.zipCode,
      pincode: shippingAddress.zipCode,
      country: shippingAddress.country,
    };

    // Cart mirror: resolve who this order's cart belongs to (reusing the
    // `user` lookup already done above avoids a second session/DB round
    // trip). Every order gets a cartId snapshot at creation time — COD
    // converts it immediately below since COD is a confirmed purchase;
    // CCAvenue deliberately does NOT convert here (see the response-callback
    // route) so an abandoned CCAvenue payment still shows up as an active
    // cart for the admin.
    const cartIdentity: CartIdentity = user
      ? { kind: "user", userId: user._id.toString() }
      : { kind: "guest", guestToken: request.cookies.get(CART_TOKEN_COOKIE)?.value || null };
    // A Shop Now order (buyNow) buys one item, not the saved cart: it isn't
    // linked to the cart, so nothing converts the cart for it.
    const linkedCart = body.buyNow === true ? null : await getOrCreateActiveCart(cartIdentity);
    const orderCart = linkedCart?.cart;
    const newGuestToken = linkedCart?.newGuestToken;
    // So a late sync of this browser's cart is recognised as already ordered
    if (orderCart) await addCartRef(orderCart._id, parseCartRef(body.cartRef));

    const order = await Order.create({
      orderNumber,
      user: user?._id,
      guestEmail: user ? undefined : shippingAddress.email,
      guestName: user ? undefined : shippingAddress.name,
      guestPhone: user ? undefined : cleanPhone,
      items: verifiedItems,
      totalAmount: realTotal,
      couponCode: verifiedCouponCode,
      discountAmount: verifiedDiscountAmount,
      shippingAmount: realShipping,
      shippingBreakdown: realShippingBreakdown,
      codCharge: realCodCharge,
      shippingAddress: mappedAddress,
      paymentMethod: paymentMethod || "cod",
      paymentStatus: "pending",
      orderStatus: "pending",
      totalTaxableValue: Math.round(totalTaxableValue * 100) / 100,
      totalGstAmount: Math.round(totalGstAmount * 100) / 100,
      cartId: orderCart?._id,
      ...((paymentMethod || "cod") === "cod" && { codTracking: newCodTracking() }),
    });

    if ((paymentMethod || "cod") === "cod") {
      await markCartConverted(orderCart?._id, order._id, verifiedItems);
    }

    if (user) await syncUserContactFromOrder(user._id, mappedAddress);

    const recipientEmail = user?.email || shippingAddress.email;
    const recipientName = user?.name || shippingAddress.name;

    // Only send "order received" emails for payment methods that confirm
    // immediately (COD). Razorpay and CCAvenue send their own confirmation
    // emails once payment is verified, in their respective callback routes.
    if (paymentMethod === "cod") {
       await autoCreateShiprocketOrder(order._id.toString());

      const { clientIp, userAgent, fbp, fbc, eventSourceUrl } = getRequestMeta(request);
      sendCapiPurchaseEvent({
        eventId: order._id.toString(),
        value: order.totalAmount,
        contents: verifiedItems.map((item) => ({
          id: item.product.toString(),
          quantity: item.quantity,
          item_price: item.price,
        })),
        eventSourceUrl,
        user: {
          email: recipientEmail,
          phone: mappedAddress.phone,
          fullName: recipientName,
          city: mappedAddress.city,
          state: mappedAddress.state,
          zip: mappedAddress.zipCode,
          country: mappedAddress.country,
          clientIp,
          userAgent,
          fbp,
          fbc,
        },
      }).catch((err) => console.error("[meta-capi] COD purchase event failed:", err));

      // Not awaited — it never throws, and ScaleChat must not hold up the order.
      void sendOrderConfirmationWhatsApp(order._id);

      try {
        const populatedOrder = await Order.findById(order._id)
          .populate("items.product")
          .lean();

        if (populatedOrder) {
          const itemsData = populatedOrder.items.map((item: any) => ({
            name: item.product?.name || "Product",
            quantity: item.quantity,
            price: item.price,
            selectedSize: item.selectedSize,
          }));

          const orderDate = new Date(order.createdAt).toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' });

          const confirmationEmail = getOrderConfirmationEmail({
            orderId: order.orderNumber,
            customerName: recipientName,
            items: itemsData,
            total: order.totalAmount,
            orderDate: orderDate,
            ...orderSummaryFields(populatedOrder),
          });

          await sendEmail({
            to: recipientEmail,
            ...confirmationEmail,
          });

          const adminEmailHtml = getAdminOrderNotificationEmail({
            // Shipping, COD charge and discount; the explicit fields below take precedence.
            ...orderSummaryFields(populatedOrder),
            customerName: recipientName,
            customerEmail: recipientEmail,
            customerPhone: user?.phone || cleanPhone || "N/A",
            orderId: order.orderNumber,
            items: itemsData,
            totalAmount: order.totalAmount,
            paymentStatus: order.paymentStatus,
            paymentMethod: order.paymentMethod,
            shippingAddress: mappedAddress,
            orderDate: orderDate,
          });

          await sendEmail({
            to: process.env.GMAIL_EMAIL || "nezal@gmail.com",
            subject: `🚨 NEW ORDER - ${order.orderNumber}`,
            html: adminEmailHtml,
          });
        }
      } catch (emailError) {
        console.error("Failed to send order emails:", emailError);
      }
    }

    const response = NextResponse.json(
      {
        orderId: order._id,
        orderNumber: order.orderNumber,
        amount: order.totalAmount,
      },
      { status: 201 }
    );
    if (newGuestToken) setCartTokenCookie(response, newGuestToken);
    return response;
  } catch (error) {
    console.error("Error creating order:", error);
    return NextResponse.json(
      { error: "Failed to create order" },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  // Unchanged — order history stays login-only, guests have no account to list against
  try {
    const session = await getServerSession();

    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await connectDB();

    const user = await User.findOne({ email: session.user.email });

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const orders = await Order.find({
      ...ownedOrdersFilter(user),
      paymentStatus: { $ne: "failed" }
    })
      // No admin review notes, review flag or Shiprocket errors (lib/order-access.ts)
      .select(CUSTOMER_ORDER_PROJECTION)
      .sort({ createdAt: -1 })
      .populate("items.product");

    return NextResponse.json(orders);
  } catch (error) {
    console.error("Error fetching orders:", error);
    return NextResponse.json(
      { error: "Failed to fetch orders" },
      { status: 500 }
    );
  }
}
