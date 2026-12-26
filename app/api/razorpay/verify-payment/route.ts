// app/api/razorpay/verify-payment/route.ts
import { connectDB } from "@/lib/db"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { User } from "@/lib/models/user"
import { getServerSession } from "next-auth"
import { type NextRequest, NextResponse } from "next/server"
import crypto from "crypto"
import { sendEmail, getOrderConfirmationEmail, getAdminOrderNotificationEmail } from "@/lib/email"
import { orderSummaryFields } from "@/lib/email-templates"
import { autoCreateShiprocketOrder } from "@/lib/shiprocket"
import { sendCapiPurchaseEvent, getRequestMeta } from "@/lib/meta-capi"
import { syncUserContactFromOrder } from "@/lib/syncUserContact"
import { CART_TOKEN_COOKIE, addCartRef, getOrCreateActiveCart, markCartConverted, parseCartRef, setCartTokenCookie, type CartIdentity } from "@/lib/cart-server"
import { redeemCoupon } from "@/lib/coupon-server"
import { readRazorpayCheckout } from "@/lib/razorpay-checkout"
import { notifyProductWebhook } from "@/lib/shiprocket-webhooks"
import { sendOrderConfirmationWhatsApp } from "@/lib/whatsapp-order"
import Razorpay from "razorpay"


const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID!,
  key_secret: process.env.RAZORPAY_KEY_SECRET!,
})


export async function POST(request: NextRequest) {
  try {
    const { razorpayOrderId, razorpayPaymentId, razorpaySignature, checkout: signedCheckout, buyNow, cartRef } = await request.json()

    const body = razorpayOrderId + "|" + razorpayPaymentId
    const expectedSignature = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!).update(body).digest("hex")

    if (expectedSignature !== razorpaySignature) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
    }

    // What this payment was started for (create-order): the items, amounts and
    // address are read from here, so nothing sent with the request can differ
    const checkout = readRazorpayCheckout(signedCheckout, razorpayOrderId)
    if (!checkout) {
      console.error(`[razorpay/verify-payment] No valid checkout for ${razorpayOrderId}, payment ${razorpayPaymentId}`)
      return NextResponse.json({ error: "This payment couldn't be matched to an order. Please contact support." }, { status: 400 })
    }
    const { quote, shippingAddress } = checkout
    const verifiedItems = quote.lines

    const razorpayOrder = await razorpay.orders.fetch(razorpayOrderId)
    const expectedAmountPaise = Math.round(quote.total * 100)
    if (Number(razorpayOrder.amount) !== expectedAmountPaise) {
      console.error(`Amount mismatch: order total ${expectedAmountPaise}, Razorpay order ${razorpayOrder.amount}`)
      return NextResponse.json({ error: "Payment amount mismatch" }, { status: 400 })
    }

    await connectDB()

    const session = await getServerSession()
    let user = null

    if (session?.user?.email) {
      user = await User.findOne({ email: session.user.email })
      if (!user) {
        return NextResponse.json({ error: "User not found" }, { status: 404 })
      }
    } else {
      if (!shippingAddress?.email) {
        return NextResponse.json(
          { error: "Email is required to place an order" },
          { status: 400 }
        )
      }
    }

    // Idempotency check
    const existingOrder = await Order.findOne({ razorpayPaymentId })
    if (existingOrder) {
      return NextResponse.json({ success: true, orderId: existingOrder._id })
    }

    // Cart mirror: unlike CCAvenue, this route is hit via a same-origin
    // client fetch (not a cross-site redirect), so the session/guest cookie
    // is reliably present and identity can be resolved here directly.
    // Razorpay never creates a pending local Order before payment succeeds,
    // so this is the first and only place a Razorpay cart gets converted.
    const cartIdentity: CartIdentity = user
      ? { kind: "user", userId: user._id.toString() }
      : { kind: "guest", guestToken: request.cookies.get(CART_TOKEN_COOKIE)?.value || null }
    // A Shop Now order (buyNow) buys one item, not the saved cart: it isn't
    // linked to the cart, so nothing converts the cart for it.
    const linkedCart = buyNow === true ? null : await getOrCreateActiveCart(cartIdentity)
    const orderCart = linkedCart?.cart
    const newGuestToken = linkedCart?.newGuestToken
    // So a late sync of this browser's cart is recognised as already ordered
    if (orderCart) await addCartRef(orderCart._id, parseCartRef(cartRef))

    const mappedAddress = {
      name: shippingAddress.name,
      phone: shippingAddress.phone,
      street: shippingAddress.street,
      address: shippingAddress.street,
      city: shippingAddress.city,
      state: shippingAddress.state,
      zipCode: shippingAddress.zipCode,
      pincode: shippingAddress.zipCode,
      country: shippingAddress.country,
    }

    const order: any = await Order.create({
      orderNumber: `ORD-${Date.now()}`,
      user: user?._id,
      guestEmail: user ? undefined : shippingAddress.email,
      guestName: user ? undefined : shippingAddress.name,
      guestPhone: user ? undefined : shippingAddress.phone,
      items: verifiedItems,
      totalAmount: quote.total,
      couponCode: quote.couponCode,
      discountAmount: quote.discountAmount,
      shippingAmount: quote.shippingAmount,
      shippingBreakdown: quote.shippingBreakdown,
      totalTaxableValue: quote.totalTaxableValue,
      totalGstAmount: quote.totalGstAmount,
      shippingAddress: mappedAddress,
      paymentMethod: "razorpay",
      paymentStatus: "completed",
      orderStatus: "processing",
      razorpayOrderId,
      razorpayPaymentId,
      cartId: orderCart?._id,
    })

    // Counted now that it is paid. The discount was given when the payment
    // started, so if the coupon ran out or expired since then the order still
    // goes ahead and is marked for an admin to look at.
    if (quote.couponCode) {
      const redeemResult = await redeemCoupon(quote.couponCode)
      if (!redeemResult.success) {
        console.error(`[razorpay/verify-payment] Coupon use not counted for order ${order._id}: ${redeemResult.error}`)
        await Order.updateOne(
          { _id: order._id },
          { $set: { couponDiscrepancy: `Coupon "${quote.couponCode}" was valid when the payment started, but its use couldn't be counted once it was paid. The customer paid the discounted total.` } }
        )
      }
    }

    // Signature already verified above and payment status is "completed" —
    // this is a confirmed purchase, so convert now.
    await markCartConverted(orderCart?._id, order._id, verifiedItems)

    if (user) await syncUserContactFromOrder(user._id, mappedAddress);

    await autoCreateShiprocketOrder(order._id.toString())

    await Promise.all(
      verifiedItems.map(async (item) => {
        const quantity = item.quantity
        if (quantity && item.product) {
          const updatedProduct = await Product.findByIdAndUpdate(
            item.product,
            { $inc: { stock: -quantity } },
            { returnDocument: "after" }
          )
            .populate("company", "name")
            .populate("category", "name")
          // Fire-and-forget — a Shiprocket outage must never block order confirmation.
          if (updatedProduct) void notifyProductWebhook(updatedProduct.toObject())
        }
      }),
    )

    const recipientEmail = user?.email || shippingAddress.email
    const recipientName = user?.name || shippingAddress.name

    const { clientIp, userAgent, fbp, fbc, eventSourceUrl } = getRequestMeta(request)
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
    }).catch((err) => console.error("[meta-capi] Razorpay purchase event failed:", err))

    // Not awaited — it never throws, and ScaleChat must not hold up the order.
    void sendOrderConfirmationWhatsApp(order._id)

    try {
      const populatedOrder = await Order.findById(order._id)
        .populate("items.product")
        .lean()

      if (populatedOrder) {
        const itemsData = populatedOrder.items.map((item: any) => ({
          name: item.product?.name || "Product",
          quantity: item.quantity,
          price: item.price,
          selectedSize: item.selectedSize,
        }))

        const orderDate = new Date(order.createdAt).toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' })

        const confirmationEmail = getOrderConfirmationEmail({
          orderId: order.orderNumber,
          customerName: recipientName,
          items: itemsData,
          total: order.totalAmount,
          orderDate: orderDate,
          paymentStatus: "completed",
          ...orderSummaryFields(populatedOrder),
        })

        await sendEmail({
          to: recipientEmail,
          ...confirmationEmail,
        })

        const adminEmailHtml = getAdminOrderNotificationEmail({
          // Shipping, COD charge and discount; the explicit fields below take precedence.
          ...orderSummaryFields(populatedOrder),
          customerName: recipientName,
          customerEmail: recipientEmail,
          customerPhone: user?.phone || shippingAddress.phone || "N/A",
          orderId: order.orderNumber,
          items: itemsData,
          totalAmount: order.totalAmount,
          paymentStatus: order.paymentStatus,
          paymentMethod: order.paymentMethod,
          shippingAddress: mappedAddress,
          orderDate: orderDate,
        })

        await sendEmail({
          to: process.env.GMAIL_EMAIL || "nezal@gmail.com",
          subject: `🚨 NEW ORDER - ${order.orderNumber}`,
          html: adminEmailHtml,
        })
      }
    } catch (emailError) {
      console.error("Failed to send order emails:", emailError)
    }

    const response = NextResponse.json({
      success: true,
      orderId: order._id,
    })
    if (newGuestToken) setCartTokenCookie(response, newGuestToken)
    return response
  } catch (error) {
    console.error("Payment verification error:", error)
    return NextResponse.json({ error: "Payment verification failed" }, { status: 500 })
  }
}