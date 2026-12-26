// lib/checkout-quote.ts
//
// What an order on our own checkout costs. The server works out every part:
// item prices, coupon, delivery, COD charge and total. The browser sends which
// items, which address and the total it showed. That total is only compared:
// when it isn't the right one, nothing is ordered and the customer is shown
// the right one to confirm. Used by /api/orders (COD, CCAvenue) and
// /api/razorpay/create-order.
import { validateCouponServerSide } from "@/lib/coupon-server"
import { getActiveFlashSaleMap } from "@/lib/flashSale"
import { getCheckoutSettings } from "@/lib/payment-settings"
import { CheckoutItemError, priceCheckoutLines, type CheckoutLine } from "@/lib/checkout-items"
import {
  codChargeFor,
  isDeliveryFree,
  offeredPaymentMethods,
  roundMoney,
  sameAmount,
  usesCourierCodCharge,
  type OwnPaymentMethod,
} from "@/lib/checkout-math"
import {
  DeliveryRateError,
  isPincode,
  lookUpDeliveryRate,
  readDeliveryRate,
  signDeliveryRate,
  type DeliveryRate,
  type ParcelLine,
} from "@/lib/delivery-rate"

export interface CheckoutRequest {
  items: unknown
  pincode: unknown
  paymentMethod: OwnPaymentMethod
  couponCode?: unknown
  /** The delivery rate the page showed, as signed by the server */
  deliveryToken?: unknown
}

export interface CheckoutQuote {
  lines: CheckoutLine[]
  itemsTotal: number
  couponCode: string | null
  discountAmount: number
  /** Why the coupon that was sent isn't in this total */
  couponError: string | null
  freeDelivery: boolean
  shippingAmount: number
  shippingBreakdown: DeliveryRate["breakdown"]
  codCharge: number
  total: number
  totalTaxableValue: number
  totalGstAmount: number
  /** The rate used, for the page to show; null when none was needed */
  delivery: (DeliveryRate & { token: string | null }) | null
}

const NO_COURIER_CHARGE: DeliveryRate["breakdown"] = {
  baseCourierRate: 0,
  smartOrderFee: 0,
  rateDriftBuffer: 0,
  courierNameQuoted: null,
}

/** Needs a connected database. Throws CheckoutItemError or DeliveryRateError. */
export async function quoteCheckout(request: CheckoutRequest): Promise<CheckoutQuote> {
  const { paymentMethod } = request
  const [settings, flashSaleMap] = await Promise.all([getCheckoutSettings(), getActiveFlashSaleMap()])

  if (!offeredPaymentMethods(settings).includes(paymentMethod)) {
    throw new CheckoutItemError("This payment method isn't available right now. Please choose another one.")
  }
  if (!isPincode(request.pincode)) {
    throw new CheckoutItemError("Please enter a valid 6-digit pincode.")
  }
  const pincode = String(request.pincode)

  const { lines, products } = await priceCheckoutLines(request.items, flashSaleMap)
  const itemsTotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0)

  let couponCode: string | null = null
  let discountAmount = 0
  let couponError: string | null = null
  if (request.couponCode) {
    const result = await validateCouponServerSide(String(request.couponCode), itemsTotal)
    if (result.valid) {
      couponCode = result.coupon.code
      discountAmount = Math.min(Math.max(0, result.discountAmount ?? 0), itemsTotal)
    } else {
      couponError = result.error || "This coupon is no longer valid."
    }
  }
  const afterDiscount = Math.max(0, itemsTotal - discountAmount)

  const freeDelivery = isDeliveryFree(settings, itemsTotal)
  let delivery: CheckoutQuote["delivery"] = null
  if (!freeDelivery || usesCourierCodCharge(settings, paymentMethod)) {
    const parcel: ParcelLine[] = lines.map((line) => ({
      productId: String(line.product),
      size: line.selectedSize?.size ?? null,
      quantity: line.quantity,
    }))
    const shown = readDeliveryRate(request.deliveryToken, pincode, parcel)
    const rate = shown ?? (await lookUpDeliveryRate(pincode, parcel, products)).rate
    delivery = {
      ...rate,
      token: shown ? String(request.deliveryToken) : signDeliveryRate(pincode, parcel, rate),
    }
  }

  const shippingAmount = freeDelivery ? 0 : roundMoney(delivery!.charge)
  const codCharge = codChargeFor(settings, paymentMethod, afterDiscount, delivery?.codCharge ?? 0)

  return {
    lines,
    itemsTotal: roundMoney(itemsTotal),
    couponCode,
    discountAmount: roundMoney(discountAmount),
    couponError,
    freeDelivery,
    shippingAmount,
    shippingBreakdown: freeDelivery ? NO_COURIER_CHARGE : delivery!.breakdown,
    codCharge,
    total: roundMoney(afterDiscount + shippingAmount + codCharge),
    totalTaxableValue: roundMoney(lines.reduce((sum, line) => sum + line.taxableValue, 0)),
    totalGstAmount: roundMoney(lines.reduce((sum, line) => sum + line.gstAmount, 0)),
    delivery,
  }
}

/** The same quote with no coupon: what the order costs once a coupon can't be used. */
export function withoutCoupon(request: CheckoutRequest, quote: CheckoutQuote, couponError: string) {
  return quoteCheckout({ ...request, couponCode: undefined, deliveryToken: quote.delivery?.token ?? request.deliveryToken }).then(
    (fresh) => ({ ...fresh, couponError })
  )
}

/** What the page needs to show a quote and to order at it. */
export type ShownQuote = ReturnType<typeof shownQuote>

export function shownQuote(quote: CheckoutQuote) {
  return {
    items: quote.lines.map((line) => ({
      name: line.name,
      size: line.selectedSize?.size ?? null,
      unit: line.selectedSize?.unit ?? null,
      quantity: line.quantity,
      price: line.price,
    })),
    itemsTotal: quote.itemsTotal,
    couponCode: quote.couponCode,
    discountAmount: quote.discountAmount,
    couponError: quote.couponError,
    freeDelivery: quote.freeDelivery,
    shippingAmount: quote.shippingAmount,
    codCharge: quote.codCharge,
    total: quote.total,
    delivery: quote.delivery && {
      charge: quote.delivery.charge,
      codCharge: quote.delivery.codCharge,
      breakdown: quote.delivery.breakdown,
      token: quote.delivery.token,
    },
  }
}

export interface CheckoutRefusal {
  status: number
  body: { error: string; code?: string; quote?: ShownQuote }
}

/**
 * null when the order can go ahead at quote.total. Otherwise the answer to
 * send: the customer has to see the right total and confirm it first.
 */
export function refusalFor(quote: CheckoutQuote, shownTotal: unknown): CheckoutRefusal | null {
  if (quote.couponError) {
    return { status: 400, body: { error: quote.couponError, code: "COUPON_NOT_VALID", quote: shownQuote(quote) } }
  }
  if (!sameAmount(shownTotal, quote.total)) {
    return {
      status: 409,
      body: {
        error: `The total for this order is now ₹${quote.total.toFixed(2)}. Please refresh the page to see it, then order again.`,
        code: "TOTAL_CHANGED",
        quote: shownQuote(quote),
      },
    }
  }
  return null
}

/** The answer for an error quoteCheckout() throws on purpose; null for any other. */
export function refusalForError(error: unknown): CheckoutRefusal | null {
  if (error instanceof CheckoutItemError) return { status: 400, body: { error: error.message } }
  if (error instanceof DeliveryRateError) {
    return { status: error.code === "NOT_SERVICEABLE" ? 400 : 503, body: { error: error.message, code: error.code } }
  }
  return null
}
