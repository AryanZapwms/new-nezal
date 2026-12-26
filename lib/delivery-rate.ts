// lib/delivery-rate.ts
//
// The delivery charge of our own checkout, always worked out here on the
// server from the products' saved weights and sizes. Used by
// /api/shipping-rate (what the page shows) and lib/checkout-quote.ts (what is
// charged). A rate that can't be found is an error, never Rs 0.
import { NOT_SERVICEABLE, RATE_UNAVAILABLE } from "@/lib/checkout-math"
import { getShippingRate } from "@/lib/shiprocket"
import { readSignedData, signData } from "@/lib/signed-data"

/** One line of the parcel. size is the size or pack name, if one was chosen. */
export interface ParcelLine {
  productId: string
  size?: string | null
  quantity: number
}

export interface DeliveryRate {
  /** Delivery charge in rupees, without any COD charge */
  charge: number
  /** What the courier charges for collecting cash */
  codCharge: number
  breakdown: {
    baseCourierRate: number
    smartOrderFee: number
    rateDriftBuffer: number
    courierNameQuoted: string | null
  }
}

export class DeliveryRateError extends Error {
  constructor(
    public code: "NOT_SERVICEABLE" | "DELIVERY_RATE_UNAVAILABLE",
    message: string
  ) {
    super(message)
  }
}

// Added to every courier quote; both are 0 today
const SMART_ORDER_FEE = 0
const RATE_DRIFT_BUFFER = 0
export const SHIPPING_BUFFER = SMART_ORDER_FEE + RATE_DRIFT_BUFFER

const LOOKUP_TIMEOUT_MS = 15_000
// How long a customer is sure of the delivery charge they were shown
const RATE_VALID_MS = 30 * 60 * 1000

export function isPincode(value: unknown): boolean {
  return /^\d{6}$/.test(String(value ?? ""))
}

/** Weight and box: each line's own size first, then the product. */
export function parcelOf(lines: ParcelLine[], products: Map<string, any>) {
  const dims = lines.map((line) => {
    const product = products.get(line.productId)
    const size = line.size ? product?.sizes?.find((s: any) => s.size === line.size) : null
    return {
      quantity: line.quantity,
      weight: size?.weight ?? product?.weight ?? 0.3,
      length: size?.length ?? product?.length ?? 10,
      breadth: size?.breadth ?? product?.breadth ?? 10,
      height: size?.height ?? product?.height ?? 10,
    }
  })
  return {
    weight: dims.reduce((sum, d) => sum + d.weight * d.quantity, 0),
    length: Math.max(...dims.map((d) => d.length)),
    breadth: Math.max(...dims.map((d) => d.breadth)),
    height: dims.reduce((sum, d) => sum + d.height * d.quantity, 0),
  }
}

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("delivery rate lookup timed out")), LOOKUP_TIMEOUT_MS)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Asks the courier for the rate. Always for a COD parcel, whatever the payment
 * method, so the delivery charge doesn't change when the customer switches.
 * Throws DeliveryRateError.
 */
export async function lookUpDeliveryRate(pincode: string, lines: ParcelLine[], products: Map<string, any>) {
  const parcel = parcelOf(lines, products)
  let result: Awaited<ReturnType<typeof getShippingRate>>
  try {
    result = await withTimeout(
      getShippingRate({ ...parcel, deliveryPincode: pincode, weight: Math.max(parcel.weight, 0.1), cod: true })
    )
  } catch (error) {
    console.error("[delivery-rate] lookup failed:", error instanceof Error ? error.message : error)
    throw new DeliveryRateError("DELIVERY_RATE_UNAVAILABLE", RATE_UNAVAILABLE)
  }

  if (!result) throw new DeliveryRateError("DELIVERY_RATE_UNAVAILABLE", RATE_UNAVAILABLE)
  const { cheapest, options } = result
  if (!cheapest) throw new DeliveryRateError("NOT_SERVICEABLE", NOT_SERVICEABLE)

  const freight = Number(cheapest.freightCharge)
  if (!Number.isFinite(freight) || freight <= 0) {
    console.error("[delivery-rate] the courier's quote has no usable charge")
    throw new DeliveryRateError("DELIVERY_RATE_UNAVAILABLE", RATE_UNAVAILABLE)
  }

  const codCharge = Number(cheapest.codCharge)
  const rate: DeliveryRate = {
    charge: freight + SHIPPING_BUFFER,
    codCharge: Number.isFinite(codCharge) && codCharge > 0 ? codCharge : 0,
    breakdown: {
      baseCourierRate: cheapest.rate,
      smartOrderFee: SMART_ORDER_FEE,
      rateDriftBuffer: RATE_DRIFT_BUFFER,
      courierNameQuoted: cheapest.courierName ?? null,
    },
  }
  return { rate, cheapest, options, weight: parcel.weight }
}

// ── The rate the customer was shown ───────────────────────────────────────
// Courier prices move, and a second lookup can fail. So the rate is signed and
// handed to the page, and the order uses it if it is for the same pincode and
// the same items. Anything else is looked up again.

const PURPOSE = "delivery-rate"

function parcelKey(pincode: string, lines: ParcelLine[]): string {
  return JSON.stringify([pincode, lines.map((l) => [l.productId, l.size || "", l.quantity]).sort()])
}

export function signDeliveryRate(pincode: string, lines: ParcelLine[], rate: DeliveryRate): string | null {
  return signData(PURPOSE, { parcel: parcelKey(pincode, lines), rate }, RATE_VALID_MS)
}

export function readDeliveryRate(token: unknown, pincode: string, lines: ParcelLine[]): DeliveryRate | null {
  const signed = readSignedData<{ parcel: string; rate: DeliveryRate }>(PURPOSE, token)
  return signed && signed.parcel === parcelKey(pincode, lines) ? signed.rate : null
}
