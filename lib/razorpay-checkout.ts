// lib/razorpay-checkout.ts
//
// A Razorpay order is saved only once it is paid. What it contains is fixed
// when the payment starts: the priced items, coupon, delivery and address are
// signed, given to the page and handed back after payment. So a price, coupon
// or rate that changes while the customer pays doesn't change their order.
import type { CheckoutQuote } from "@/lib/checkout-quote"
import { readSignedData, signData } from "@/lib/signed-data"

const PURPOSE = "razorpay-checkout"
// Long enough for a slow payment
const VALID_MS = 7 * 24 * 60 * 60 * 1000

export interface RazorpayCheckout {
  razorpayOrderId: string
  quote: Pick<
    CheckoutQuote,
    "lines" | "couponCode" | "discountAmount" | "shippingAmount" | "shippingBreakdown" | "total" | "totalTaxableValue" | "totalGstAmount"
  >
  shippingAddress: Record<string, string>
}

export function signRazorpayCheckout(razorpayOrderId: string, quote: CheckoutQuote, shippingAddress: any): string | null {
  const { lines, couponCode, discountAmount, shippingAmount, shippingBreakdown, total, totalTaxableValue, totalGstAmount } = quote
  const { name, email, phone, street, city, state, zipCode, country } = shippingAddress ?? {}
  return signData(
    PURPOSE,
    {
      razorpayOrderId,
      quote: { lines, couponCode, discountAmount, shippingAmount, shippingBreakdown, total, totalTaxableValue, totalGstAmount },
      shippingAddress: { name, email, phone, street, city, state, zipCode, country },
    },
    VALID_MS
  )
}

/** The order this payment is for, or null when it isn't one we started. */
export function readRazorpayCheckout(token: unknown, razorpayOrderId: unknown): RazorpayCheckout | null {
  const checkout = readSignedData<RazorpayCheckout>(PURPOSE, token)
  return checkout && checkout.razorpayOrderId === razorpayOrderId ? checkout : null
}
