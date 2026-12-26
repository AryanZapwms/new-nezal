// tests/checkout-helpers.ts
//
// Orders on our own checkout, placed the way the checkout page places them.
import crypto from "crypto"
import { NextRequest } from "next/server"
import { PaymentSettings } from "@/lib/models/payment-settings"

/**
 * Free delivery on every order and every payment method on, for tests that
 * aren't about delivery: the total is then the items less any coupon.
 */
export async function useFreeDelivery(extra: object = {}) {
  await PaymentSettings.deleteMany({})
  await PaymentSettings.create({
    enableCOD: true,
    enableCCAvenue: true,
    enableRazorpay: true,
    freeShippingEnabled: true,
    freeShippingThreshold: 1,
    ...extra,
  })
}

export function postJson(path: string, body: unknown, cookie?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })
}

type Handler = (request: NextRequest) => Promise<Response>

/** Posts an order; when another total comes back, confirms it as the dialog does. */
export async function postConfirmed(handler: Handler, path: string, body: any, cookie?: string): Promise<Response> {
  const first = await handler(postJson(path, body, cookie))
  if (first.status !== 409) return first
  const { quote } = await first.json()
  return handler(
    postJson(path, { ...body, totalAmount: quote.total, couponCode: quote.couponCode ?? undefined, deliveryToken: quote.delivery?.token }, cookie)
  )
}

/** What Razorpay's checkout hands back after a payment. */
export function razorpayAnswer(razorpayOrderId: string, razorpayPaymentId: string) {
  const razorpaySignature = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex")
  return { razorpayOrderId, razorpayPaymentId, razorpaySignature }
}
