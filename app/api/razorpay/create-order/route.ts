// app/api/razorpay/create-order/route.ts
import { type NextRequest, NextResponse } from "next/server"
import Razorpay from "razorpay"
import { connectDB } from "@/lib/db"
import { quoteCheckout, refusalFor, refusalForError } from "@/lib/checkout-quote"
import { signRazorpayCheckout } from "@/lib/razorpay-checkout"

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID!,
  key_secret: process.env.RAZORPAY_KEY_SECRET!,
})

// Starts a Razorpay payment for the total the server works out. `checkout` is
// that order, signed: verify-payment saves exactly what was paid for.
export async function POST(request: NextRequest) {
  try {
    const { items, shippingAddress, couponCode, deliveryToken, totalAmount } = await request.json()

    await connectDB()
    const quote = await quoteCheckout({
      items,
      pincode: shippingAddress?.zipCode,
      paymentMethod: "razorpay",
      couponCode,
      deliveryToken,
    })
    const refusal = refusalFor(quote, totalAmount)
    if (refusal) return NextResponse.json(refusal.body, { status: refusal.status })

    const amount = Math.round(quote.total * 100) // paise
    if (amount <= 0) {
      return NextResponse.json({ error: "Invalid amount" }, { status: 400 })
    }

    const options = {
      amount,
      currency: "INR",
      payment_capture: 1, // Auto-capture after successful payment
    }
    const razorpayOrder = await razorpay.orders.create(options)

    const checkout = signRazorpayCheckout(razorpayOrder.id, quote, shippingAddress)
    if (!checkout) throw new Error("NEXTAUTH_SECRET is not set")

    return NextResponse.json({
      id: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      checkout,
    })
  } catch (error) {
    const refusal = refusalForError(error)
    if (refusal) return NextResponse.json(refusal.body, { status: refusal.status })
    console.error("Razorpay error:", error)
    return NextResponse.json({ error: "Failed to create Razorpay order" }, { status: 500 })
  }
}
