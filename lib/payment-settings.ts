// lib/payment-settings.ts
//
// The admin's payment and delivery settings, read on the server.
import { PaymentSettings } from "@/lib/models/payment-settings"
import type { CheckoutSettings } from "@/lib/checkout-math"

export const DEFAULT_PAYMENT_SETTINGS = {
  enableCOD: true,
  enableRazorpay: false,
  enableCCAvenue: true,
  minCODAmount: 0,
  maxCODAmount: 100000,
  freeShippingEnabled: false,
  freeShippingThreshold: 0,
  codFeeEnabled: false,
  codFeeType: "flat" as const,
  codFeeValue: 0,
  codFeeMin: 0,
  useRealTimeCodCharge: false,
}

/** The saved settings over the defaults. Never writes. Needs a connected database. */
export async function getCheckoutSettings(): Promise<CheckoutSettings> {
  const saved = await PaymentSettings.findOne({}).lean()
  return { ...DEFAULT_PAYMENT_SETTINGS, ...(saved as CheckoutSettings | null) }
}
