// lib/checkout-math.ts
//
// The delivery and COD rules of our own checkout, as plain functions. The
// checkout page uses them to show a total and the server uses them to work out
// the one that is charged (lib/checkout-quote.ts), so the two always agree.

export interface CheckoutSettings {
  enableCOD?: boolean
  enableRazorpay?: boolean
  enableCCAvenue?: boolean
  freeShippingEnabled?: boolean
  freeShippingThreshold?: number
  codFeeEnabled?: boolean
  codFeeType?: "flat" | "percentage"
  codFeeValue?: number
  codFeeMin?: number
  useRealTimeCodCharge?: boolean
}

export const NOT_SERVICEABLE = "Sorry, we can't deliver to this pincode. Please check it or use another address."
export const RATE_UNAVAILABLE = "We couldn't work out the delivery charge just now. Please try again in a moment."

export type OwnPaymentMethod = "cod" | "ccavenue" | "razorpay"

/** Rupees to the nearest paisa. */
export function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100
}

/** Whether two rupee amounts are the same to the paisa. */
export function sameAmount(a: unknown, b: number): boolean {
  return typeof a === "number" && Number.isFinite(a) && roundMoney(a) === roundMoney(b)
}

/** Free delivery is earned on the item total before any coupon. */
export function isDeliveryFree(settings: CheckoutSettings | null | undefined, itemsTotal: number): boolean {
  const limit = settings?.freeShippingThreshold ?? 0
  return !!settings?.freeShippingEnabled && limit > 0 && itemsTotal >= limit
}

/** Whether the COD charge is the courier's own quote rather than a set fee. */
export function usesCourierCodCharge(settings: CheckoutSettings | null | undefined, method: string): boolean {
  return method === "cod" && !!settings?.codFeeEnabled && !!settings.useRealTimeCodCharge
}

/**
 * The COD handling charge. afterDiscount is the item total less the coupon;
 * courierCodCharge is used only when usesCourierCodCharge() is true.
 */
export function codChargeFor(
  settings: CheckoutSettings | null | undefined,
  method: string,
  afterDiscount: number,
  courierCodCharge: number
): number {
  if (method !== "cod" || !settings?.codFeeEnabled) return 0
  if (settings.useRealTimeCodCharge) return roundMoney(Math.max(0, courierCodCharge))
  if (settings.codFeeType === "percentage") {
    const share = afterDiscount * ((settings.codFeeValue ?? 0) / 100)
    return roundMoney(Math.max(0, share, settings.codFeeMin ?? 0))
  }
  return roundMoney(Math.max(0, settings.codFeeValue ?? 0))
}

/** The payment methods the checkout offers, in order. Pay Online when none is on. */
export function offeredPaymentMethods(settings: CheckoutSettings | null | undefined): OwnPaymentMethod[] {
  if (!settings) return ["ccavenue", "cod"]
  const methods: OwnPaymentMethod[] = []
  if (settings.enableCCAvenue) methods.push("ccavenue")
  if (settings.enableRazorpay) methods.push("razorpay")
  if (settings.enableCOD) methods.push("cod")
  return methods.length > 0 ? methods : ["ccavenue"]
}
