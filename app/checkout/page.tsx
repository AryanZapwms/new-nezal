// app/checkout/page.tsx
"use client"

import { useEffect, useRef, useState, Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useSession } from "next-auth/react"
import { useCartStore } from "@/lib/store/cart-store"
import { toCartLines } from "@/lib/cart-lines"
import { useBuyNowStore } from "@/lib/store/buy-now-store"
import { CheckoutForm } from "@/components/checkout-form"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { trackInitiateCheckout, trackAddPaymentInfo } from "@/lib/facebook-pixel"
import { Zap } from "lucide-react"
import Image from "next/image"
import { Tag, Truck, ShoppingBag } from "lucide-react"
import { useCheckoutStore } from "@/lib/store/checkout-store"
import { useCartHydrated } from "@/hooks/use-cart-hydrated"
import { useLiveCartPrices, cartItemKey } from "@/hooks/use-live-cart-prices"
import { PriceUpdatedNote } from "@/components/price-updated-note"
import { TotalChangedDialog } from "@/components/total-changed-dialog"
import {
  codChargeFor,
  isDeliveryFree,
  NOT_SERVICEABLE,
  offeredPaymentMethods,
  RATE_UNAVAILABLE,
  roundMoney,
  usesCourierCodCharge,
  type CheckoutSettings,
} from "@/lib/checkout-math"
import type { ShownQuote } from "@/lib/checkout-quote"


declare global {
  interface Window {
    Razorpay: any
  }
}

// What the order is placed at: the total the customer has seen
interface AgreedTotal {
  total: number
  couponCode: string
  deliveryToken: string | null
}

// ===== Loader components (unchanged) =====
function TopProgressBar({ visible }: { visible: boolean }) {
  return (
    <div className={`fixed top-0 left-0 right-0 h-1 z-50 ${visible ? "block" : "hidden"}`}>
      <div className="h-1 bg-gradient-to-r from-transparent via-[--color-brand-primary]/80 to-transparent animate-[progress_2s_linear_infinite]" />
      <style>{`
        @keyframes progress {
          0% { transform: translateX(-100%); }
          50% { transform: translateX(0%); }
          100% { transform: translateX(100%); }
        }
      `}</style>
    </div>
  )
}

function FullPageLoader({ message = "Processing your request..." }: { message?: string }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white shadow-2xl rounded-2xl p-6 flex items-center gap-4">
        <svg className="w-10 h-10 animate-spin text-[--color-brand-primary]" viewBox="0 0 50 50" aria-hidden>
          <circle cx="25" cy="25" r="20" fill="none" strokeWidth="5" strokeOpacity="0.15" stroke="currentColor" />
          <path d="M45 25a20 20 0 00-20-20" fill="none" strokeWidth="5" strokeLinecap="round" stroke="currentColor" />
        </svg>
        <div>
          <p className="font-medium text-sm text-[--color-text-heading]">{message}</p>
          <p className="text-xs text-[--color-text-muted]">Please don't close or reload the page.</p>
        </div>
      </div>
    </div>
  )
}

// Form-shaped placeholders while the cart (localStorage) and the checkout
// data (payment settings + profile) load — instead of a full-page spinner.
function FormSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="h-80 rounded-2xl border border-border bg-muted/60 animate-pulse" />
      <div className="h-40 rounded-2xl border border-border bg-muted/60 animate-pulse" />
    </div>
  )
}

function SummarySkeleton() {
  return <div className="h-96 rounded-2xl border border-[#2d8116]/30 bg-muted/60 animate-pulse" aria-busy="true" />
}

// Surface CCAvenue failure/cancel redirects (?error=...) as a visible message.
// Its own component (and Suspense boundary) because useSearchParams() would
// otherwise hold the whole page behind a fallback.
function CheckoutErrorFromUrl({ onError }: { onError: (message: string) => void }) {
  const searchParams = useSearchParams()
  useEffect(() => {
    const error = searchParams?.get("error")
    if (error) {
      onError(decodeURIComponent(error.replace(/_/g, " ")))
    }
  }, [searchParams, onError])
  return null
}

export default function CheckoutPage() {
  return <CheckoutPageInner />
}

function CheckoutPageInner() {
  const router = useRouter()
  const { data: session, status } = useSession()
  const cart = useCartStore()
  const buyNow = useBuyNowStore()
  // "buy-now": only Shop Now's item (/checkout?buy-now=1, lib/store/buy-now-store.ts),
  // and the saved cart is never changed. "cart": the saved cart, as always.
  // Read from the URL after mount; the page shows its skeletons until then.
  const [mode, setMode] = useState<"cart" | "buy-now" | null>(null)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    // A Shop Now order back from a failed CCAvenue payment (/checkout?error=...):
    // its order was created but the item is still here (not yet ordered)
    const kept = useBuyNowStore.getState()
    const shopNowPaymentFailed = !!params.get("error") && !!kept.orderId && kept.items.length > 0
    setMode(params.get("buy-now") === "1" || shopNowPaymentFailed ? "buy-now" : "cart")
  }, [])
  const isBuyNow = mode === "buy-now"
  const items = isBuyNow ? buyNow.items : cart.items
  const getTotalPrice = () => items.reduce((total, item) => total + (item.discountPrice || item.price) * item.quantity, 0)
  // Once the order exists: its items leave the cart, but a Shop Now order
  // leaves the cart alone and is remembered so /order-success does too.
  const finishOrder = (orderId: string) => (isBuyNow ? buyNow.setOrderId(orderId) : cart.removeOrdered(toCartLines(items)))
  const [isLoading, setIsLoading] = useState(false)
  const [orderId, setOrderId] = useState("")
  const [paymentSettings, setPaymentSettings] = useState<CheckoutSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [userData, setUserData] = useState<any>(null)
  const [checkoutError, setCheckoutError] = useState<string | null>(null)
  const [shippingRate, setShippingRate] = useState<number | null>(null)
    
    const [shippingLoading, setShippingLoading] = useState(false)
    const [shippingError, setShippingError] = useState<string | null>(null)
    const [currentPincode, setCurrentPincode] = useState<string | null>(null)
    const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>("")

  const [couponCode, setCouponCode] = useState("")
  const [couponInput, setCouponInput] = useState("")
  const [couponLoading, setCouponLoading] = useState(false)
  const [couponError, setCouponError] = useState("")
  const [couponData, setCouponData] = useState<{
    code: string
    discountType: "percentage" | "flat"
    discountValue: number
    discountAmount: number
  } | null>(null)
  const cartHydrated = useCartHydrated()
  // Live prices + GST from the database; changed lines get a "price updated" note
  const { gstMap, priceChanges, checkPrices } = useLiveCartPrices(isBuyNow ? useBuyNowStore : useCartStore)

  // The rate as signed by the server, sent back with the order (lib/delivery-rate.ts)
  const [deliveryToken, setDeliveryToken] = useState<string | null>(null)
  const [shippingCodCharge, setShippingCodCharge] = useState<number>(0)
  // Tracks whether the /api/shipping-rate fetch for the current pincode has
  // finished (success or failure) — guards against submitting the order
  // while shippingRate/shippingCodCharge are still at their 0/null defaults.
  const [shippingRateResolved, setShippingRateResolved] = useState(false)
  // Only the latest lookup counts, when the pincode changes during one
  const rateLookup = useRef(0)
  // The server's total when it isn't the one on this page, to be confirmed
  const [totalChange, setTotalChange] = useState<{ quote: ShownQuote; shownTotal: number; address: any; paymentMethod: string } | null>(null)

      const totalGST = items.reduce((sum, item) => {
        const rate = gstMap[item.productId]
        if (!rate) return sum
        const itemTotal = (item.discountPrice || item.price) * item.quantity
        const base = itemTotal / (1 + rate / 100)
        return sum + (itemTotal - base)
      }, 0)


  const { pendingOrder, setPendingOrder, clearPendingOrder } = useCheckoutStore()

  // Once, as soon as it's known whether this is the cart or a Shop Now item
  useEffect(() => {
    if (!mode) return
    if (items.length > 0) {
      trackInitiateCheckout(
        getTotalPrice(),
        items.map((item) => ({
          id: item.productId,
          quantity: item.quantity,
          item_price: item.discountPrice || item.price,
        }))
      )
    }
  }, [mode])

  useEffect(() => {
  if (!pendingOrder) return

  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const check = async () => {
    try {
      const res = await fetch(`/api/orders/${pendingOrder.orderId}/check-abandonment`, {
        method: "POST",
      })
      const data = await res.json()
      if (cancelled) return

      if (!data.stillPending) {
        clearPendingOrder()
        return
      }

      if (data.tooSoon) {
        timer = setTimeout(check, data.remainingMs + 1000)
        return
      }

      // Email just sent, or was already sent on a previous visit — done tracking it.
      clearPendingOrder()
    } catch (err) {
      console.error("Abandonment check failed:", err)
    }
  }

  check()

  return () => {
    cancelled = true
    if (timer) clearTimeout(timer)
  }
}, [pendingOrder])

  // Payment settings and profile load in parallel (they used to run one after
  // the other). Each falls back on its own: settings to the defaults, profile
  // to nothing (guests).
  const readJson = (url: string) => fetch(url).then((res) => (res.ok ? res.json() : null))
  useEffect(() => {
    Promise.allSettled([readJson("/api/admin/payment-settings"), readJson("/api/users/profile")])
      .then(([settings, profile]) => {
        if (settings.status === "rejected") console.error("Error fetching payment settings:", settings.reason)
        setPaymentSettings(
          settings.status === "fulfilled" && settings.value ? settings.value : { enableCOD: true, enableRazorpay: false, enableCCAvenue: true }
        )
        if (profile.status === "fulfilled" && profile.value) setUserData(profile.value)
      })
      .finally(() => setLoading(false))
  }, [])

  // Razorpay's checkout script only when Razorpay is actually enabled
  const razorpayEnabled = !!paymentSettings?.enableRazorpay
  useEffect(() => {
    if (!razorpayEnabled) return
    const script = document.createElement("script")
    script.src = "https://checkout.razorpay.com/v1/checkout.js"
    script.async = true
    document.body.appendChild(script)

    return () => {
      try {
        document.body.removeChild(script)
      } catch (e) {}
    }
  }, [razorpayEnabled])

const noShippingRate = (message: string) => {
  setShippingRate(null)
  setShippingCodCharge(0)
  setDeliveryToken(null)
  setShippingError(message)
}

const fetchShippingRate = async (pincode: string) => {
  if (items.length === 0) return
  const lookup = ++rateLookup.current
  setShippingLoading(true)
  setShippingError(null)
  setShippingRateResolved(false)
  let data: any = null
  try {
    const res = await fetch("/api/shipping-rate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pincode,
        items: items.map((i) => ({ productId: i.productId, quantity: i.quantity, selectedSize: i.selectedSize })),
        cod: true,
      }),
    })
    data = await res.json()
  } catch {
    // Handled below like any other answer without a rate
  }
  if (lookup !== rateLookup.current) return

  if (data?.serviceable) {
    // The delivery charge without any COD charge, plus the same buffer the
    // server adds, so it doesn't change with the payment method.
    const buffer = (data.breakdown?.smartOrderFee ?? 0) + (data.breakdown?.rateDriftBuffer ?? 0)
    setShippingRate(data.freightCharge + buffer)
    setShippingCodCharge(data.codCharge ?? 0)
    setDeliveryToken(data.token ?? null)
  } else {
    // Never Rs 0 instead: the customer can try again or change the pincode
    noShippingRate(data?.error || RATE_UNAVAILABLE)
  }
  setShippingLoading(false)
  setShippingRateResolved(true)
}

useEffect(() => {
  if (!currentPincode) return
  fetchShippingRate(currentPincode)
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [currentPincode])


  const totalPrice = getTotalPrice()

  const totalSavings = items.reduce((sum, item) => {
    if (!item.discountPrice) return sum
    return sum + (item.price - item.discountPrice) * item.quantity
  }, 0)

  const hasFlashSaleItem = items.some((item) => !!item.flashSale)

  const handleApplyCoupon = async () => {
    const code = couponInput.trim().toUpperCase()
    if (!code) { setCouponError("Enter a coupon code."); return }
    setCouponLoading(true); setCouponError("")
    try {
      const res = await fetch("/api/coupons/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, cartTotal: totalPrice }),
      })
      const data = await res.json()
      if (!res.ok || !data.valid) {
        setCouponError(data.error || "Invalid coupon.")
        setCouponData(null)
        return
      }
      setCouponData({
        code: data.code,
        discountType: data.discountType,
        discountValue: data.discountValue,
        discountAmount: data.discountAmount,
      })
      setCouponCode(data.code)
      setCouponError("")
    } catch {
      setCouponError("Could not validate coupon. Try again.")
    } finally {
      setCouponLoading(false)
    }
  }

  const removeCoupon = () => {
    setCouponData(null)
    setCouponCode("")
    setCouponInput("")
    setCouponError("")
  }

const discountAmount = couponData?.discountAmount ?? 0
const orderSubtotal = Math.max(0, totalPrice - discountAmount)

// Free shipping is earned on the raw cart subtotal — a coupon applied later
// doesn't take it away, it's just an extra benefit stacked on top.
const freeShippingApplied = isDeliveryFree(paymentSettings, totalPrice)

const shippingCharge = freeShippingApplied ? 0 : (shippingRate ?? 0)

const codSurcharge = codChargeFor(paymentSettings, selectedPaymentMethod, orderSubtotal, shippingCodCharge)

// Known to be missing: the order can't be placed until there is a rate
const rateNeeded = !freeShippingApplied || usesCourierCodCharge(paymentSettings, selectedPaymentMethod)
const deliveryUnknown = rateNeeded && shippingRateResolved && shippingRate === null

const finalTotal = roundMoney(orderSubtotal + shippingCharge + codSurcharge)

const amountLeftForFreeShipping =
  !!paymentSettings?.freeShippingEnabled && (paymentSettings?.freeShippingThreshold ?? 0) > 0
    ? Math.max(0, (paymentSettings!.freeShippingThreshold as number) - totalPrice)
    : 0

  // An answer from the order or payment API that isn't a yes. True when it has
  // been dealt with here: the customer confirms another total, or tries the
  // delivery rate again. Nothing has been ordered or paid in either case.
  const needsAnswer = (data: any, shownTotal: number, address: any, paymentMethod: string) => {
    if (data?.quote) {
      const quote: ShownQuote = data.quote
      if (quote.delivery) {
        setShippingRate(quote.delivery.charge)
        setShippingCodCharge(quote.delivery.codCharge)
        setDeliveryToken(quote.delivery.token)
        setShippingError(null)
      }
      // Bring the page up to date behind the dialog
      if (quote.couponError) {
        removeCoupon()
        setCouponError(quote.couponError)
      } else {
        setCouponData((applied) => applied && { ...applied, discountAmount: quote.discountAmount })
      }
      checkPrices()
      readJson("/api/admin/payment-settings").then((settings) => { if (settings) setPaymentSettings(settings) }).catch(() => {})
      setTotalChange({ quote, shownTotal, address, paymentMethod })
    } else if (data?.code === "DELIVERY_RATE_UNAVAILABLE" || data?.code === "NOT_SERVICEABLE") {
      noShippingRate(data.error)
      setShippingRateResolved(true)
    } else {
      return false
    }
    setIsLoading(false)
    return true
  }

  const handleCheckout = (shippingAddress: any, paymentMethod: string) => {
    // Guard against submitting before the shipping-rate fetch for this
    // address has resolved, or without a rate.
    if (!/^\d{6}$/.test(shippingAddress.zipCode)) {
      setCheckoutError("Please enter a valid 6-digit pincode")
      return Promise.resolve()
    }
    if (!shippingRateResolved) {
      setCheckoutError("We're still calculating your shipping cost — please wait a moment and click Place Order again.")
      return Promise.resolve()
    }
    if (deliveryUnknown) return Promise.resolve()
    return placeOrder(shippingAddress, paymentMethod, { total: finalTotal, couponCode, deliveryToken })
  }

  // Orders at the agreed total. The server works out the total itself and only
  // goes ahead if it is this one.
  const placeOrder = async (shippingAddress: any, paymentMethod: string, agreed: AgreedTotal) => {
    setIsLoading(true)
    setCheckoutError(null)
    // A cart checkout from this tab: forget any earlier Shop Now here, so a
    // failed payment brings back the cart, not that item
    if (!isBuyNow) buyNow.clear()
     trackAddPaymentInfo(agreed.total, items.map((item) => item.productId))
    const order = {
      items: items.map((item) => ({
        product: item.productId,
        quantity: item.quantity,
        selectedSize: item.selectedSize,
      })),
      shippingAddress,
      totalAmount: agreed.total,
      deliveryToken: agreed.deliveryToken || undefined,
      couponCode: agreed.couponCode || undefined,
    }
    // Shop Now: the order isn't linked to (or converting) the saved cart.
    // cartRef: the cart being ordered, so a late sync can't bring it back
    // (lib/store/cart-sync.ts)
    const cartLink = { buyNow: isBuyNow || undefined, cartRef: isBuyNow ? undefined : cart.cartRef }
    try {

      if (paymentMethod === "cod") {
  const orderResponse = await fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...order, ...cartLink, paymentMethod: "cod" }),
  })

        const orderData = await orderResponse.json()
        if (!orderResponse.ok) {
          if (needsAnswer(orderData, agreed.total, shippingAddress, paymentMethod)) return
          throw new Error(orderData.error)
        }

        finishOrder(orderData.orderId)
        setIsLoading(false)
        router.push(`/order-success/${orderData.orderId}`)
        return
      }

      if (paymentMethod === "ccavenue") {
        const orderResponse = await fetch("/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...order, ...cartLink, paymentMethod: "ccavenue" }),
        })

        const orderData = await orderResponse.json()
        if (!orderResponse.ok) {
          if (needsAnswer(orderData, agreed.total, shippingAddress, paymentMethod)) return
          throw new Error(orderData.error || "Failed to create order")
        }

          setPendingOrder({ orderId: orderData.orderId, createdAt: Date.now() })
          // Before leaving for CCAvenue, so /order-success (or a failed
          // payment back on /checkout) knows this was the Shop Now order
          if (isBuyNow) buyNow.setOrderId(orderData.orderId)

        const initiateResponse = await fetch("/api/ccavenue/initiate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            orderId: orderData.orderId,
            billingName: shippingAddress.name,
            billingEmail: shippingAddress.email || session?.user?.email,
            billingPhone: shippingAddress.phone,
            billingAddress: shippingAddress.street,
            billingCity: shippingAddress.city,
            billingState: shippingAddress.state,
            billingZip: shippingAddress.zipCode,
            billingCountry: shippingAddress.country,
          }),
        })

        const initiateData = await initiateResponse.json()
        if (!initiateResponse.ok) throw new Error(initiateData.error || "Failed to initiate payment")

        
        const form = document.createElement("form")
        form.method = "POST"
        form.action = initiateData.actionUrl

        const encRequestInput = document.createElement("input")
        encRequestInput.type = "hidden"
        encRequestInput.name = "encRequest"
        encRequestInput.value = initiateData.encRequest
        form.appendChild(encRequestInput)

        const accessCodeInput = document.createElement("input")
        accessCodeInput.type = "hidden"
        accessCodeInput.name = "access_code"
        accessCodeInput.value = initiateData.accessCode
        form.appendChild(accessCodeInput)

        document.body.appendChild(form)
        form.submit()
        return
      }

      if (paymentMethod === "razorpay") {
        const razorpayResponse = await fetch("/api/razorpay/create-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(order),
        })

        const razorpayOrder = await razorpayResponse.json()
        if (!razorpayResponse.ok) {
          if (needsAnswer(razorpayOrder, agreed.total, shippingAddress, paymentMethod)) return
          throw new Error(razorpayOrder.error || "Failed to create Razorpay order")
        }

        const options = {
          key: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID,
          order_id: razorpayOrder.id,
          amount: razorpayOrder.amount,
          currency: razorpayOrder.currency,
          name: "Nezal",
          description: "Skincare Products",
          handler: async (response: any) => {
            try {
              const verifyResponse = await fetch("/api/razorpay/verify-payment", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  razorpayOrderId: response.razorpay_order_id,
                  razorpayPaymentId: response.razorpay_payment_id,
                  razorpaySignature: response.razorpay_signature,
                  // The order this payment is for, as signed when it started
                  checkout: razorpayOrder.checkout,
                  ...cartLink,
                }),
              })

              const verifyData = await verifyResponse.json()
              if (verifyResponse.ok && verifyData.orderId) {
                finishOrder(verifyData.orderId)
                setIsLoading(false)
                router.push(`/order-success/${verifyData.orderId}`)
              } else {
                 try {
        await fetch("/api/email/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            // Recipient is always the signed-in account email (server-enforced).
            type: "payment-failed",
            subject: "Payment Verification Failed - Nezal",
            data: {
              customerName: shippingAddress.name || session?.user?.name || "Customer",
              totalAmount: agreed.total,
              reason: "We couldn't verify your payment. If money was deducted, it will be refunded automatically.",
            },
          }),
        })
      } catch (emailErr) {
        console.error("Failed to send payment-failed email:", emailErr)
      }
      setIsLoading(false)
      alert("Payment verification failed. Please contact support.")
    }
              
            } catch (error) {
              console.error("Payment verification error:", error)
              setIsLoading(false)
              alert("Payment verification failed. Please try again.")
            }
          },
          modal: {
  ondismiss: async () => {
    try {
      await fetch("/api/email/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // Recipient is always the signed-in account email (server-enforced).
          type: "payment-failed",
          subject: "Payment Cancelled - Nezal",
          data: {
            customerName: shippingAddress.name || session?.user?.name || "Customer",
            totalAmount: agreed.total,
            reason: "You cancelled the payment window before completing it.",
          },
        }),
      })
    } catch (emailErr) {
      console.error("Failed to send payment-cancelled email:", emailErr)
    }
    alert("Payment cancelled. Your order was not created.")
    setIsLoading(false)
  },
},
          prefill: {
            email: session?.user?.email || shippingAddress?.email,
            name: session?.user?.name || shippingAddress?.name,
          },
        }

        const razorpay = new window.Razorpay(options)
        razorpay.open()
      }
    } catch (error) {
      console.error("Checkout error:", error)
      alert(`Checkout failed: ${error instanceof Error ? error.message : "Please try again."}`)
      setIsLoading(false)
    }
  }

  // The total was confirmed in the dialog: order at exactly that one
  const confirmTotal = () => {
    if (!totalChange) return
    const { quote, address, paymentMethod } = totalChange
    setTotalChange(null)
    void placeOrder(address, paymentMethod, {
      total: quote.total,
      couponCode: quote.couponCode ?? "",
      deliveryToken: quote.delivery?.token ?? deliveryToken,
    })
  }

  // ===== Loading states =====
  // The page shell renders straight away. The form waits for the session and
  // checkout data (it reads its initial values and payment methods once, on
  // mount); the order summary waits for the saved cart to be read.
  const formReady = cartHydrated && mode !== null && status !== "loading" && !loading
  // /checkout?buy-now=1 with no Shop Now item kept in this tab (e.g. opened
  // in a new tab, or already ordered): say so instead of showing the cart
  const buyNowMissing = isBuyNow && items.length === 0

  const availablePaymentMethods = offeredPaymentMethods(paymentSettings)

  return (
    <main className="min-h-screen bg-[--color-bg-page] ">
      <TopProgressBar visible={isLoading} />
      <Suspense fallback={null}>
        <CheckoutErrorFromUrl onError={setCheckoutError} />
      </Suspense>

      <div className="container-nezal py-6 sm:py-8 lg:py-10">
        <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-[--color-text-heading] mb-8">Checkout</h1>

        {checkoutError && (
          <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            Payment was not completed: {checkoutError}. Please try again.
          </div>
        )}

        {buyNowMissing ? (
          <div
            role="status"
            data-buy-now-missing
            className="max-w-xl rounded-2xl border border-[#2d8116] bg-white p-6 text-[#222421]"
          >
            <p className="text-lg font-semibold text-[#024a21]">There's no Shop Now item to check out here</p>
            <p className="mt-2 text-sm">
              It may already be ordered, or this page was opened in a new tab. Go back to the product and tap
              Shop Now again, or check out your cart.
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => router.push("/shop")}
                className="h-10 rounded-xl px-4 text-sm font-semibold text-white bg-[#09813b]"
              >
                Continue shopping
              </button>
              <button
                type="button"
                onClick={() => router.push("/cart")}
                className="h-10 rounded-xl border border-[#2d8116] px-4 text-sm font-semibold text-[#2d8116]"
              >
                Go to cart
              </button>
            </div>
          </div>
        ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-8">
          {/* Checkout Form – 2/3 */}
          <div className="lg:col-span-2">
            {!formReady ? <FormSkeleton /> : (
            <CheckoutForm
              totalAmount={finalTotal}
              onSubmit={handleCheckout}
              onZipCodeChange={setCurrentPincode}
              onPaymentMethodChange={setSelectedPaymentMethod}
              availablePaymentMethods={availablePaymentMethods}
              initialData={{
                name: userData?.name || session?.user?.name || "",
                email: userData?.email || session?.user?.email || "",
                phone: userData?.phone || "",
                street: userData?.address || "",
                city: userData?.city || "",
                state: userData?.state || "",
                zipCode: userData?.pincode || "",
                country: "India",
              }}
              isSubmitting={isLoading}
              shippingReady={shippingRateResolved || !currentPincode}
              deliveryProblem={
                deliveryUnknown && currentPincode
                  ? { message: shippingError || RATE_UNAVAILABLE, onRetry: () => fetchShippingRate(currentPincode) }
                  : null
              }
            />
            )}
          </div>

         {/* Order Summary – 1/3 */}
<div className="lg:col-span-1">
  {!cartHydrated || !mode ? <SummarySkeleton /> : (
  <Card className="sticky top-20 border border-[#2d8116] rounded-2xl shadow-sm bg-white overflow-hidden">
    <CardHeader className="pb-4 flex-row items-center gap-3">
      <div className="w-8 h-8 rounded-lg bg-[#2d8116]/10 flex items-center justify-center text-[#2d8116] flex-shrink-0">
        <ShoppingBag className="w-4 h-4" />
      </div>
      <CardTitle className="text-base font-semibold text-[#2d8116]">
        Order Summary
        <span className="ml-2 text-xs font-normal text-[#2d8116]">
          ({items.reduce((n, i) => n + i.quantity, 0)} {items.reduce((n, i) => n + i.quantity, 0) === 1 ? "item" : "items"})
        </span>
      </CardTitle>
    </CardHeader>

    <CardContent className="space-y-5">

     {/* Items */}
<div className="space-y-3">
  {items.map((item) => (
    <div
      key={cartItemKey(item)}
      className="flex items-start gap-3 rounded-xl border border-[#2d8116] bg-[#ebffe6] p-3"
    >
      {/* Product Image */}
      <div className="relative flex-shrink-0">
        <div className="relative w-16 h-16 rounded-xl overflow-hidden border border-[#2d8116]/20 bg-[#f5faf3]">
          {item.image && (
            <Image
              src={item.image}
              alt={item.name}
              fill
              sizes="64px"
              className="object-cover"
            />
          )}
        </div>

        {/* Quantity Badge */}
        <span className="absolute -top-2 -right-2 flex h-6 min-w-[24px] items-center justify-center rounded-full bg-[#2d8116] px-1.5 text-[11px] font-bold text-white shadow-md ring-2 ring-white">
          {item.quantity}
        </span>
      </div>

      {/* Product Details */}
      <div className="min-w-0 flex-1">
        <h4 className="line-clamp-2 text-sm font-semibold text-[#2d8116]">
          {item.name}
        </h4>

        {item.selectedSize && (
          <p className="mt-1 text-xs text-[#222421]">
            {item.selectedSize.size} • {item.selectedSize.quantity}
            {item.selectedSize.unit}
          </p>
        )}

        <PriceUpdatedNote change={priceChanges[cartItemKey(item)]} className="mt-1" />

        <div className="mt-2 flex flex-wrap items-center gap-2">
          {item.ritual && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#2d8116]/10 px-2 py-1 text-[10px] font-semibold text-[#2d8116]">
              ✨ {item.ritual.name}
            </span>
          )}

          {item.flashSale && item.discountPrice && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#E4432B] px-2 py-1 text-[10px] font-bold text-white">
              <Zap className="h-3 w-3 fill-current" />
              {item.flashSale.discountPercent}% OFF
            </span>
          )}
        </div>
      </div>

      {/* Price */}
      <div className="flex flex-col items-end flex-shrink-0">
        <span className="text-base font-bold text-[#2d8116]">
          ₹{((item.discountPrice || item.price) * item.quantity).toFixed(2)}
        </span>

        {item.discountPrice && (
          <span className="mt-1 text-xs text-[#2d8116] line-through">
            ₹{(item.price * item.quantity).toFixed(2)}
          </span>
        )}
      </div>
    </div>
  ))}
</div>

      {/* Coupon input */}
      <div className="border-t border-[#2d8116] pt-4">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-[#2d8116] mb-2">
          <Tag className="w-3 h-3" /> Coupon Code
        </p>

        {couponData ? (
          <div className="flex items-center justify-between bg-green-50 border border-green-200 rounded-xl px-3 py-2.5">
            <div>
              <p className="text-sm font-bold text-green-700 font-mono">{couponData.code}</p>
              <p className="text-xs text-green-600 mt-0.5">
                {couponData.discountType === "percentage"
                  ? `${couponData.discountValue}% off applied`
                  : `₹${couponData.discountValue} off applied`}
              </p>
            </div>
            <button
              onClick={removeCoupon}
              className="text-xs font-semibold text-red-500 hover:text-red-700 transition-colors ml-2"
            >
              Remove
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                type="text"
                value={couponInput}
                onChange={(e) => { setCouponInput(e.target.value.toUpperCase()); setCouponError("") }}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleApplyCoupon() } }}
                placeholder="Enter code e.g. NEZAL25"
                className="flex-1 h-10 px-3 text-sm font-mono uppercase rounded-xl border border-[#2d8116] focus:outline-none focus:border-[#2d8116] transition-colors bg-white"
              />
              <button
                onClick={handleApplyCoupon}
                disabled={couponLoading || !couponInput.trim()}
                className="px-4 h-10 rounded-xl text-sm font-semibold text-white bg-[#09813b] transition-all disabled:opacity-50 flex-shrink-0"
              >
                {couponLoading ? "..." : "Apply"}
              </button>
            </div>
            {couponError && (
              <p className="text-xs text-red-500 flex items-center gap-1">
                <span>✕</span> {couponError}
              </p>
            )}
          </div>
        )}
      </div>

<div className="border-t border-[#2d8116] pt-4 space-y-2.5">
  {(() => {
    const taxableValue = totalPrice - totalGST

    const gstByRate = items.reduce((acc, item) => {
      const rate = gstMap[item.productId]
      if (!rate) return acc
      const itemTotal = (item.discountPrice || item.price) * item.quantity
      const base = itemTotal / (1 + rate / 100)
      acc[rate] = (acc[rate] || 0) + (itemTotal - base)
      return acc
    }, {} as Record<number, number>)

    const sortedRates = Object.keys(gstByRate).map(Number).sort((a, b) => a - b)

    return (
      <>
        <div className="flex justify-between text-sm">
          <span className="text-[#a4a4a4]">Product Cost</span>
          <span className="font-medium text-[#2d8116]">₹{taxableValue.toFixed(2)}</span>
        </div>
        {sortedRates.map((rate) => (
          <div key={rate} className="flex justify-between text-sm pl-3">
            <span className="text-[#a4a4a4]">GST {rate}%</span>
            <span className="font-medium text-[#2d8116]">₹{gstByRate[rate].toFixed(2)}</span>
          </div>
        ))}
        {/* <div className="flex justify-between text-sm">
          <span className="text-[#a4a4a4]">Total GST</span>
          <span className="font-medium text-[#2d8116]">₹{totalGST.toFixed(2)}</span>
        </div> */}
        <div className="flex justify-between text-sm pt-1.5 border-t border-[#2d8116]/20">
          <span className="font-semibold text-[#024a21]">Total Product Cost</span>
          <span className="font-semibold text-[#2d8116]">
              ₹{totalPrice.toFixed(2)}
          </span>
        </div>
      </>
    )
  })()}

  {totalSavings > 0 && (
    <div className="flex justify-between text-sm">
      <span className="flex items-center gap-1" style={{ color: hasFlashSaleItem ? "#E4432B" : "#2d8116" }}>
        <Zap className="w-3.5 h-3.5 fill-current" />
        {hasFlashSaleItem ? "Flash Sale Savings" : "Sale Savings"}
      </span>
      <span className="font-medium" style={{ color: hasFlashSaleItem ? "#E4432B" : "#2d8116" }}>
        − ₹{totalSavings.toFixed(2)}
      </span>
    </div>
  )}

  {couponData && (
    <div className="flex justify-between text-sm">
      <span className="text-green-600 font-medium">Coupon ({couponData.code})</span>
      <span className="font-medium text-green-600">−₹{discountAmount.toFixed(2)}</span>
    </div>
  )}

  <div className="flex justify-between items-center text-sm">
    <span className="flex items-center gap-1.5 text-[#858585]">
      <Truck className="w-3.5 h-3.5" /> Shipping Cost
    </span>
    {shippingLoading ? (
      <span className="text-xs text-[#858585] animate-pulse">Calculating…</span>
    ) : freeShippingApplied ? (
      <span className="font-medium text-[#2d8116]">FREE</span>
    ) : shippingRate !== null ? (
      <span className="font-medium text-[#2d8116]">₹{shippingRate.toFixed(2)}</span>
    ) : (
      <span className="text-xs text-[#858585]">{deliveryUnknown ? "Not available" : "Enter pincode to calculate"}</span>
    )}
  </div>
  {shippingError && (rateNeeded || shippingError === NOT_SERVICEABLE) && <p className="text-xs text-red-500">{shippingError}</p>}

{selectedPaymentMethod === "cod" && codSurcharge > 0 && (
  <div className="flex justify-between items-center text-sm">
    <span className="text-[#858585]">COD Handling Charge</span>
    <span className="font-medium text-[#2d8116]">₹{codSurcharge.toFixed(2)}</span>
  </div>
)}
{selectedPaymentMethod === "cod" && codSurcharge > 0 && (
  <p className="text-xs text-[#ffffff] bg-[#396336] border p-2 rounded-lg">
   * Cash on Delivery orders include a small handling fee.
  </p>
)}

  {!freeShippingApplied && amountLeftForFreeShipping > 0 && (
    <p className="text-xs text-[#2d8116] bg-[#ebffe6] border border-[#2d8116]/30 rounded-lg px-3 py-2">
      Add ₹{amountLeftForFreeShipping.toFixed(2)} more to get FREE shipping!
    </p>
  )}
</div>

      {/* Final total */}
      <div className="rounded-xl bg-[--color-bg-cream] px-4 py-3.5 flex justify-between items-center">
        <span className="font-semibold text-[#024a21]">Total</span>
        <div className="text-right">
          {/* {couponData && (
            <p className="text-xs line-through text-[#858585] font-normal leading-none mb-0.5">
              ₹{totalPrice.toFixed(2)}
            </p>
          )} */}
          <span className="text-xl font-bold text-[#2d8116]">₹{finalTotal.toFixed(2)}</span>
        </div>
      </div>

    </CardContent>
  </Card>
  )}
</div>

        </div>
        )}
      </div>

      <TotalChangedDialog
        quote={totalChange?.quote ?? null}
        shownTotal={totalChange?.shownTotal ?? 0}
        payOnline={totalChange?.paymentMethod !== "cod"}
        onConfirm={confirmTotal}
        onCancel={() => setTotalChange(null)}
      />

      {isLoading && <FullPageLoader message="Redirecting to payment..." />}
    </main>
  )
}