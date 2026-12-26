// app/admin/orders/page.tsx
"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useSession } from "next-auth/react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { Eye, MapPin, CreditCard, Package, Truck, ExternalLink, Search, ShoppingBag, RefreshCw, Ban, RotateCw, Trash2, Upload, Clock } from "lucide-react"
import { SHIPROCKET_ADDRESS_MAX } from "@/lib/shiprocket-address"
import { hasShiprocketShipment, shippingLabel } from "@/lib/shipping-label"
import { COD_LABELS, COD_STATES, codStateOf, paymentTaken, type CodState, type CodTracking } from "@/lib/cod-status"
import { OrderReview } from "@/components/admin/order-review"
import type { ReviewRecord } from "@/lib/order-review"
import { canReceiveCod, CodActionDialog, CodDetails, CodStatusCell, type CodAction } from "@/components/admin/cod-status"
import { CodPayoutDialog } from "@/components/admin/cod-payout"
import { CodUnpaidDialog } from "@/components/admin/cod-unpaid"

interface OrderItem {
  product?: {
    _id?: string
    name?: string
    sizes?: Array<{
      size: string
      unit: string
      quantity: number
      price: number
      discountPrice?: number
    }>
  }
  productId?: string
  productName?: string
  quantity?: number
  price?: number
  gstPercent?: number
  taxableValue?: number
  gstAmount?: number
  selectedSize?: {
    size: string
    unit: string
    quantity: number
    price: number
    discountPrice?: number
  }
}

interface ShippingAddress {
  name?: string
  phone?: string
  street?: string
  address?: string
  city?: string
  state?: string
  pincode?: string
  zipCode?: string
  country?: string
}

interface Order {
  _id: string
  orderNumber?: string
  user?: { _id?: string; name?: string; email?: string; phone?: string }
  guestName?: string
  guestEmail?: string
  guestPhone?: string
  items: OrderItem[]
  shippingAddress?: ShippingAddress
  shippingBreakdown?: {
    baseCourierRate?: number
    smartOrderFee?: number
    rateDriftBuffer?: number
    courierNameQuoted?: string
  }
  totalAmount: number
  couponCode?: string | null
  discountAmount?: number
  couponDiscrepancy?: string | null
  shippingAmount?: number
  codCharge?: number   // ← add
  totalTaxableValue?: number
  totalGstAmount?: number
  paymentStatus?: string
  paymentMethod?: string
  shiprocketPaymentType?: string | null
  codTracking?: CodTracking | null
  orderStatus?: string
  razorpayOrderId?: string
  razorpayPaymentId?: string
  createdAt?: string
  shiprocketOrderId?: number
  shiprocketLogisticsOrderId?: number | null
  shiprocketShipmentId?: number
  awbCode?: string
  courierName?: string
  trackingUrl?: string
  shippingStatus?: string
  shiprocketError?: string | null
  needsReview?: boolean
  reviewNotes?: string[]
  reviewHistory?: ReviewRecord[]
  cancellation?: {
  status: "none" | "requested" | "approved" | "rejected" | "completed"
  type?: "cancel" | "return" | null
  reason?: string
  note?: string
  requestedAt?: string
  processedAt?: string
  adminNote?: string
  refund?: {
    status: "none" | "not_applicable" | "initiated" | "success" | "failed"
    amount?: number
    initiatedAt?: string
    completedAt?: string
    failureReason?: string
  }
}
}

// Stored by app/api/shiprocket/order-webhook/[secret]/route.ts.
const SHIPROCKET_CHECKOUT = "shiprocket_checkout"

function paymentMethodLabel(method: string | undefined, long = false): string {
  if (method === "cod") return long ? "Cash on Delivery" : "COD"
  if (method === "ccavenue") return "CCAvenue"
  if (method === SHIPROCKET_CHECKOUT) return "Shiprocket Checkout"
  return "Razorpay"
}

// Shiprocket shipment creation failed (lib/shiprocket.ts records
// shippingStatus "needs_attention" + shiprocketError) and no shipment exists since.
function shipmentFailed(order: Order): boolean {
  return (
    (order.shippingStatus === "needs_attention" || !!order.shiprocketError) &&
    !hasShiprocketShipment(order) &&
    order.orderStatus !== "cancelled"
  )
}

// The shipping address can be corrected until a shipment exists — after that,
// Shiprocket's copy is the one the courier uses
// (app/api/admin/orders/[id]/shipping-address).
function canEditShippingAddress(order: Order): boolean {
  return !hasShiprocketShipment(order) && order.orderStatus !== "cancelled"
}

type AddressForm = { name: string; phone: string; address: string; city: string; state: string; pincode: string }

function AddressField({
  label,
  value,
  onChange,
  multiline,
  hint,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  multiline?: boolean
  hint?: React.ReactNode
}) {
  const className =
    "mt-0.5 w-full rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-emerald-600/30"
  return (
    <label className="block">
      <span className="text-xs text-gray-400">{label}</span>
      {multiline ? (
        <textarea rows={3} value={value} onChange={(e) => onChange(e.target.value)} className={className} />
      ) : (
        <input value={value} onChange={(e) => onChange(e.target.value)} className={className} />
      )}
      {hint}
    </label>
  )
}

export default function AdminOrdersPage() {
  const router = useRouter()
  const { data: session } = useSession()
  const [orders, setOrders] = useState<Order[]>([])
  const [loading, setLoading] = useState(true)
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const [shippingId, setShippingId] = useState<string | null>(null)
  const [shipError, setShipError] = useState<Record<string, string>>({})
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [showDetails, setShowDetails] = useState(false)
  // Editing the shipping address in the details dialog
  const [editingAddress, setEditingAddress] = useState(false)
  const [addressForm, setAddressForm] = useState<AddressForm>({ name: "", phone: "", address: "", city: "", state: "", pincode: "" })
  const [addressSaving, setAddressSaving] = useState(false)
  const [addressError, setAddressError] = useState<string | null>(null)
  const [searchInput, setSearchInput] = useState("")
  const [searchQuery, setSearchQuery] = useState("")

  const PAGE_SIZE = 20
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [total, setTotal] = useState(0)
  const [stats, setStats] = useState({ totalOrders: 0, completed: 0, pending: 0, shipped: 0, needsReview: 0, feesCollected: 0 })
  const [codTotals, setCodTotals] = useState<Partial<Record<CodState, { count: number; amount: number }>>>({})
  const [codFilter, setCodFilter] = useState<CodState | "">("")
  const [reviewOnly, setReviewOnly] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [codAction, setCodAction] = useState<{ action: CodAction; orders: Order[] } | null>(null)
  const [codMessage, setCodMessage] = useState<string | null>(null)
  const [codDialog, setCodDialog] = useState<"payout" | "unpaid" | null>(null)
  // The newest list request, so a slower earlier one can't replace its result
  const latestFetch = useRef(0)

  // Duplicate top scrollbar synced to the table's horizontal scroll, so
  // horizontal scrolling doesn't require scrolling past the whole table first.
  const topScrollRef = useRef<HTMLDivElement>(null)
  const bottomScrollRef = useRef<HTMLDivElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  const [tableScrollWidth, setTableScrollWidth] = useState(0)


  const [cancellationActionId, setCancellationActionId] = useState<string | null>(null)
const [adminNoteInput, setAdminNoteInput] = useState("")

const [cancelTarget, setCancelTarget] = useState<Order | null>(null)
const [cancelReason, setCancelReason] = useState("")
const [cancellingId, setCancellingId] = useState<string | null>(null)

const [deleteTarget, setDeleteTarget] = useState<Order | null>(null)
const [deletingId, setDeletingId] = useState<string | null>(null)
const [deleteError, setDeleteError] = useState<string | null>(null)

  const [syncingId, setSyncingId] = useState<string | null>(null)

const handleSyncShiprocket = async (orderId: string) => {
  setSyncingId(orderId)
  try {
    const res = await fetch(`/api/admin/orders/${orderId}/sync-shiprocket`, { method: "POST" })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || "Sync failed")
    await fetchOrders()
    if (selectedOrder && selectedOrder._id === orderId) {
      setSelectedOrder({ ...selectedOrder, ...data.order })
    }
  } catch (error: any) {
    console.error("Error syncing with Shiprocket:", error)
    alert(error.message || "Sync failed")
  } finally {
    setSyncingId(null)
  }
}


const handleAdminCancel = async (orderId: string) => {
  setCancellingId(orderId)
  try {
    const res = await fetch(`/api/admin/orders/${orderId}/cancellation`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "admin_cancel", adminNote: cancelReason }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || "Failed to cancel order")
    await fetchOrders()
    if (selectedOrder && selectedOrder._id === orderId) {
      setSelectedOrder({ ...selectedOrder, ...data.order })
    }
    setCancelTarget(null)
    setCancelReason("")
  } catch (error: any) {
    console.error("Error cancelling order:", error)
    alert(error.message || "Failed to cancel order")
  } finally {
    setCancellingId(null)
  }
}

const handleDeleteOrder = async (orderId: string) => {
  setDeletingId(orderId)
  setDeleteError(null)
  try {
    const res = await fetch(`/api/admin/orders/${orderId}`, { method: "DELETE" })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || "Failed to delete order")
    setDeleteTarget(null)
    if (selectedOrder && selectedOrder._id === orderId) {
      setShowDetails(false)
      setSelectedOrder(null)
    }
    // Refetch the current page — removes the row and refreshes the
    // total/stats cards in one round-trip, same pattern as every other
    // row action on this page.
    await fetchOrders()
  } catch (error: any) {
    console.error("Error deleting order:", error)
    setDeleteError(error.message || "Failed to delete order")
  } finally {
    setDeletingId(null)
  }
}

const handleCancellationAction = async (orderId: string, action: "approve" | "reject" | "complete") => {
  setCancellationActionId(orderId)
  try {
    const res = await fetch(`/api/admin/orders/${orderId}/cancellation`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, adminNote: adminNoteInput }),
    })
    const data = await res.json()
    if (!res.ok) throw new Error("Failed to update")
    await fetchOrders()
    if (selectedOrder && selectedOrder._id === orderId) setSelectedOrder({ ...selectedOrder, ...data.order })
    setAdminNoteInput("")
  } catch (error) {
    console.error("Error updating cancellation:", error)
  } finally {
    setCancellationActionId(null)
  }
}

  useEffect(() => {
    if (!session) {
      router.push("/auth/login")
      return
    }
    if ((session.user as any)?.role !== "admin") {
      router.push("/")
      return
    }
  }, [session, router])

  // Debounce the search box so we're not hitting the API on every keystroke;
  // any new search term resets back to page 1.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput.trim())
      setPage(1)
    }, 400)
    return () => clearTimeout(t)
  }, [searchInput])

  useEffect(() => {
    if (!session || (session.user as any)?.role !== "admin") return
    fetchOrders()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, page, searchQuery, codFilter, reviewOnly])

  // A selection only ever covers orders on screen
  useEffect(() => {
    setSelectedIds([])
  }, [page, searchQuery, codFilter, reviewOnly])

  const chooseCodFilter = (state: CodState | "") => {
    setCodFilter(state)
    setPage(1)
  }

  const fetchOrders = async () => {
    const thisFetch = ++latestFetch.current
    try {
      const params = new URLSearchParams()
      params.set("page", String(page))
      params.set("limit", String(PAGE_SIZE))
      if (searchQuery) params.set("search", searchQuery)
      if (codFilter) params.set("cod", codFilter)
      if (reviewOnly) params.set("review", "needed")
      const res = await fetch(`/api/admin/orders?${params.toString()}`)
      if (!res.ok) throw new Error("Failed to fetch orders")
      const data = await res.json()
      if (thisFetch !== latestFetch.current) return
      if (Array.isArray(data)) {
        // Backward-compat fallback — shouldn't happen against the current API.
        setOrders(data)
        setTotal(data.length)
        setTotalPages(1)
      } else {
        setOrders(data.orders || [])
        setTotal(data.total ?? 0)
        setTotalPages(data.totalPages ?? 1)
        if (data.stats) setStats(data.stats)
        if (data.stats?.cod) setCodTotals(data.stats.cod)
        // The details dialog shows a copy of the order
        setSelectedOrder((open) => (data.orders || []).find((o: Order) => o._id === open?._id) ?? open)
      }
    } catch (error) {
      console.error("Error fetching orders:", error)
    } finally {
      setLoading(false)
    }
  }

  // If the current page becomes out of range (e.g. an order on the last page
  // gets cancelled/removed from the filtered set), step back into range.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [totalPages, page])

  // Keep the duplicate top scrollbar's width in sync with the real table.
  useEffect(() => {
    const table = tableRef.current
    if (!table) return
    const update = () => setTableScrollWidth(table.scrollWidth)
    update()
    const ro = new ResizeObserver(update)
    ro.observe(table)
    return () => ro.disconnect()
  }, [orders])

  const syncFromTop = () => {
    if (bottomScrollRef.current && topScrollRef.current) {
      bottomScrollRef.current.scrollLeft = topScrollRef.current.scrollLeft
    }
  }
  const syncFromBottom = () => {
    if (topScrollRef.current && bottomScrollRef.current) {
      topScrollRef.current.scrollLeft = bottomScrollRef.current.scrollLeft
    }
  }

  const updateOrderStatus = async (orderId: string, newStatus: string) => {
    setUpdatingId(orderId)
    try {
      const res = await fetch(`/api/orders/${orderId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderStatus: newStatus }),
      })
      if (!res.ok) throw new Error("Failed to update order")
      await fetchOrders()
      if (selectedOrder && selectedOrder._id === orderId) {
        setSelectedOrder({ ...selectedOrder, orderStatus: newStatus })
      }
    } catch (error) {
      console.error("Error updating order:", error)
    } finally {
      setUpdatingId(null)
    }
  }

  const updatePaymentStatus = async (orderId: string, newStatus: string) => {
    setUpdatingId(orderId)
    try {
      const res = await fetch(`/api/orders/${orderId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentStatus: newStatus }),
      })
      if (!res.ok) throw new Error("Failed to update payment status")
      await fetchOrders()
      if (selectedOrder && selectedOrder._id === orderId) {
        setSelectedOrder({ ...selectedOrder, paymentStatus: newStatus })
      }
    } catch (error) {
      console.error("Error updating payment status:", error)
    } finally {
      setUpdatingId(null)
    }
  }

  const handleShipOrder = async (orderId: string) => {
    setShippingId(orderId)
    setShipError((prev) => ({ ...prev, [orderId]: "" }))
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/ship`, { method: "POST" })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Shipment creation failed")
      await fetchOrders()
      if (selectedOrder && selectedOrder._id === orderId) {
        const updated = orders.find((o) => o._id === orderId)
        if (updated) setSelectedOrder({ ...updated, ...data })
      }
    } catch (err: any) {
      setShipError((prev) => ({ ...prev, [orderId]: err.message }))
    } finally {
      setShippingId(null)
    }
  }

  const handleViewDetails = (order: Order) => {
    setSelectedOrder(order)
    setEditingAddress(false)
    setShowDetails(true)
  }

  const startEditingAddress = (order: Order) => {
    const a = order.shippingAddress ?? {}
    setAddressForm({
      name: a.name ?? "",
      phone: a.phone ?? "",
      address: a.address || a.street || "",
      city: a.city ?? "",
      state: a.state ?? "",
      pincode: a.pincode || a.zipCode || "",
    })
    setAddressError(null)
    setEditingAddress(true)
  }

  const saveShippingAddress = async (orderId: string) => {
    setAddressSaving(true)
    setAddressError(null)
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/shipping-address`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(addressForm),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || "Couldn't save the address")
      setSelectedOrder((prev) =>
        prev && prev._id === orderId
          ? { ...prev, shippingAddress: data.shippingAddress, reviewNotes: data.reviewNotes, needsReview: data.needsReview }
          : prev
      )
      setEditingAddress(false)
      await fetchOrders()
    } catch (err: any) {
      setAddressError(err.message)
    } finally {
      setAddressSaving(false)
    }
  }

  // Prepaid and returned orders have no COD money to confirm
  const canSelect = (order: Order) => canReceiveCod(order) || codStateOf(order) === "received"
  const selectableIds = orders.filter(canSelect).map((order) => order._id)
  const selectedOrders = orders.filter((order) => selectedIds.includes(order._id))
  const receivable = selectedOrders.filter(canReceiveCod)
  const undoable = selectedOrders.filter((order) => codStateOf(order) === "received")

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="flex items-center gap-2 text-gray-400 text-sm">
          <RefreshCw className="w-4 h-4 animate-spin" /> Loading orders...
        </div>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-8">

        {/* ── Page header ──────────────────────────────────── */}
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-700 flex items-center justify-center shrink-0">
              <ShoppingBag className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Orders</h1>
              <p className="text-sm text-gray-500 mt-0.5">Track payments, fulfillment, and shipping</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" className="border-gray-200 text-gray-700" onClick={() => setCodDialog("unpaid")}>
              <Clock className="w-4 h-4" /> Unpaid COD
            </Button>
            <Button className="bg-emerald-700 hover:bg-emerald-800" onClick={() => setCodDialog("payout")}>
              <Upload className="w-4 h-4" /> Upload COD payout
            </Button>
            <Button
              variant="outline"
              size="icon"
              onClick={fetchOrders}
              className="border-gray-200 text-gray-500 hover:text-gray-900"
              title="Refresh"
            >
              <RefreshCw className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* ── Stats row ────────────────────────────────────── */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: "Total orders", value: stats.totalOrders, dot: "bg-gray-400", color: "text-gray-900" },
            { label: "Payment completed", value: stats.completed, dot: "bg-emerald-500", color: "text-emerald-700" },
            { label: "Payment pending", value: stats.pending, dot: "bg-amber-500", color: "text-amber-700" },
            { label: "Sent to Shiprocket", value: stats.shipped, dot: "bg-blue-500", color: "text-blue-700" },
            {
  label: "Smart Order + buffer fees",
  value: `₹${stats.feesCollected.toFixed(2)}`,
  dot: "bg-purple-500",
  color: "text-purple-700",
}
          ].map((stat) => (
            <div key={stat.label} className="bg-white rounded-2xl border border-gray-200 p-4">
              <div className="flex items-center gap-1.5 mb-1.5">
                <span className={`w-1.5 h-1.5 rounded-full ${stat.dot}`} />
                <p className="text-xs font-medium text-gray-500">{stat.label}</p>
              </div>
              <p className={`text-2xl font-bold tabular-nums ${stat.color}`}>{stat.value}</p>
            </div>
          ))}
        </div>

        {/* ── COD money ────────────────────────────────────── */}
        <div>
          <h2 className="text-sm font-semibold text-gray-900">
            Cash on delivery <span className="font-normal text-gray-500">(all orders, choose one to filter)</span>
          </h2>
          <div className="mt-2 grid grid-cols-2 md:grid-cols-5 gap-3">
            {COD_STATES.map((state) => (
              <button
                key={state}
                type="button"
                data-cod-total={state}
                aria-pressed={codFilter === state}
                onClick={() => chooseCodFilter(codFilter === state ? "" : state)}
                className={`text-left bg-white rounded-2xl border p-4 transition-colors hover:border-emerald-600 ${
                  codFilter === state ? "border-emerald-700 ring-1 ring-emerald-700" : "border-gray-200"
                }`}
              >
                <p className="text-xs font-medium text-gray-500">{COD_LABELS[state]}</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-gray-900">
                  ₹{(codTotals[state]?.amount ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
                <p className="text-xs text-gray-500">{codTotals[state]?.count ?? 0} orders</p>
              </button>
            ))}
          </div>
        </div>

        {codMessage && (
          <div role="status" className="flex items-start justify-between gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700">
            <p>{codMessage}</p>
            <button type="button" onClick={() => setCodMessage(null)} className="shrink-0 text-xs font-medium text-gray-500 hover:text-gray-900">
              Close
            </button>
          </div>
        )}

        {/* ── Table card ───────────────────────────────────── */}
        <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-6 py-4 border-b border-gray-100 bg-gray-50/60">
            <h2 className="font-semibold text-gray-900">
              {[reviewOnly && "Needs review", codFilter && `COD: ${COD_LABELS[codFilter]}`].filter(Boolean).join(", ") || "All orders"} ({total})
            </h2>
            <button
              type="button"
              aria-pressed={reviewOnly}
              onClick={() => { setReviewOnly(!reviewOnly); setPage(1) }}
              className={`h-10 w-full sm:w-auto sm:ml-auto shrink-0 rounded-lg border px-3 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                reviewOnly ? "border-amber-500 bg-amber-50 font-medium text-amber-900" : "border-gray-200 bg-white text-gray-700 hover:border-amber-400"
              }`}
            >
              Needs review ({stats.needsReview ?? 0})
            </button>
            <select
              aria-label="Filter by COD status"
              value={codFilter}
              onChange={(e) => chooseCodFilter(e.target.value as CodState | "")}
              className="h-10 w-full sm:w-auto rounded-lg border border-gray-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="">COD status: all orders</option>
              {COD_STATES.map((state) => (
                <option key={state} value={state}>{COD_LABELS[state]}</option>
              ))}
            </select>
            <div className="relative w-full sm:w-80">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by order ID or customer name..."
                className="w-full h-10 pl-9 pr-3 text-sm rounded-lg border border-gray-200 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-shadow"
              />
            </div>
          </div>

          {selectedOrders.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-6 py-3 text-sm" data-cod-bulk>
              <span className="font-medium text-gray-900">
                {selectedOrders.length} selected, ₹{selectedOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0).toFixed(2)}
              </span>
              <Button size="sm" className="h-8 bg-emerald-700 hover:bg-emerald-800" disabled={!receivable.length} onClick={() => setCodAction({ action: "receive", orders: receivable })}>
                Mark received ({receivable.length})
              </Button>
              <Button size="sm" variant="outline" className="h-8" disabled={!undoable.length} onClick={() => setCodAction({ action: "undo", orders: undoable })}>
                Undo received ({undoable.length})
              </Button>
              <Button size="sm" variant="ghost" className="h-8" onClick={() => setSelectedIds([])}>Clear</Button>
            </div>
          )}

          {total === 0 && reviewOnly ? (
            <div className="py-16 text-center">
              <p className="text-sm font-medium text-gray-700">
                No orders need review{codFilter && ` with COD status "${COD_LABELS[codFilter]}"`}{searchQuery && ` and match "${searchQuery}"`}
              </p>
            </div>
          ) : total === 0 && codFilter ? (
            <div className="py-16 text-center">
              <p className="text-sm font-medium text-gray-700">No orders with COD status "{COD_LABELS[codFilter]}"{searchQuery && ` match "${searchQuery}"`}</p>
            </div>
          ) : total === 0 && !searchQuery ? (
            <div className="py-16 text-center">
              <div className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center mx-auto mb-3">
                <ShoppingBag className="w-5 h-5 text-gray-400" />
              </div>
              <p className="text-sm font-medium text-gray-700">No orders found</p>
            </div>
          ) : total === 0 ? (
            <div className="py-16 text-center">
              <p className="text-sm font-medium text-gray-700">No orders match "{searchQuery}"</p>
              <p className="text-xs text-gray-400 mt-1">Try a different search term.</p>
            </div>
          ) : (
            <>
            {/* Duplicate top scrollbar, synced to the table body's horizontal scroll */}
            <div
              ref={topScrollRef}
              onScroll={syncFromTop}
              className="overflow-x-auto overflow-y-hidden"
              style={{ height: 16 }}
            >
              <div style={{ width: tableScrollWidth, height: 1 }} />
            </div>
            <div ref={bottomScrollRef} onScroll={syncFromBottom} className="overflow-x-auto">
              <table ref={tableRef} className="w-full text-sm border-collapse">
                <thead>
  <tr className="text-left text-xs font-semibold uppercase tracking-wide text-gray-400 border-b border-gray-100">
    <th className="py-3 px-3 sticky text-center left-0 bg-gray-50/60 z-10 border">
      <div className="flex items-center justify-center gap-2">
        <input
          type="checkbox"
          aria-label="Select all COD orders on this page"
          className="h-4 w-4 accent-emerald-700"
          disabled={!selectableIds.length}
          checked={!!selectableIds.length && selectableIds.every((id) => selectedIds.includes(id))}
          onChange={(e) => setSelectedIds(e.target.checked ? selectableIds : [])}
        />
        Actions
      </div>
    </th>
    <th className="py-3 px-6 border text-center">Order ID</th>
    <th className="py-3 px-3 border text-center">Customer</th>
    <th className="py-3 px-3 border text-center">Items</th>
    <th className="py-3 px-3 border text-center">Amount</th>
    <th className="py-3 px-3 border text-center">Payment</th>
    <th className="py-3 px-3 border text-center">Method</th>
    <th className="py-3 px-3 border text-center">GST</th>
    <th className="py-3 px-3 border text-center">Shipping</th>
    <th className="py-3 px-3 border text-center">COD Fee</th>
    <th className="py-3 px-3 border text-center">COD Status</th>
    <th className="py-3 px-3 border text-center">Date</th>
    <th className="py-3 px-3 border text-center">Return/Cancel</th>
  </tr>
</thead>
                <tbody>
  {orders.map((order) => (
    <tr key={order._id} className="border-b border-gray-50 last:border-0 hover:bg-gray-50/60 transition-colors border">
      <td className="py-3.5 px-3 sticky left-0 bg-white hover:bg-gray-50/60 z-10 border-gray-300 border">
        <div className="flex items-center gap-1">
          <input
            type="checkbox"
            aria-label={`Select order ${order.orderNumber || order._id}`}
            className={`mr-1 h-4 w-4 shrink-0 accent-emerald-700 ${canSelect(order) ? "" : "invisible"}`}
            disabled={!canSelect(order)}
            checked={selectedIds.includes(order._id)}
            onChange={(e) => setSelectedIds((ids) => (e.target.checked ? [...ids, order._id] : ids.filter((id) => id !== order._id)))}
          />
          {order.shiprocketOrderId && order.cancellation?.status !== "completed" && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => handleSyncShiprocket(order._id)}
              disabled={syncingId === order._id}
              className="text-gray-400 hover:text-blue-600 border"
              title="Sync status from Shiprocket"
            >
              <RotateCw className={`w-4 h-4 ${syncingId === order._id ? "animate-spin" : ""}`} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => handleViewDetails(order)}
            className="text-gray-400 hover:text-emerald-700 border"
            title="View details"
          >
            <Eye className="w-4 h-4" />
          </Button>
          {order.orderStatus !== "cancelled" && order.orderStatus !== "delivered" && (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setCancelTarget(order)}
              className="text-gray-400 hover:text-rose-60 border bg-[#fb6c6c] hover:bg-[#a90303] text-white"
              title="Cancel order"
            >
              <Ban className="w-4 h-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setDeleteTarget(order)}
            disabled={!!order.shiprocketOrderId}
            className="text-gray-400 hover:text-red-600 border disabled:opacity-30 disabled:hover:text-gray-400"
            title={order.shiprocketOrderId ? "Cancel the Shiprocket shipment first, then delete" : "Delete order"}
          >
            <Trash2 className="w-4 h-4" />
          </Button>
        </div>
      </td>
      <td className="py-3.5 px-6 font-mono text-xs font-semibold text-gray-700 border-gray-300 border">
        {order.orderNumber || order._id.slice(-6)}
      </td>
      <td className="py-3.5 px-3 border-gray-300 border">
        <p className="font-medium text-sm text-gray-900">{order.user?.name || order.guestName || "Guest"}</p>
        <p className="text-xs text-gray-400">{order.user?.email || order.guestEmail}</p>
      </td>
      <td className="py-3.5 px-3 text-xs border-gray-300 border">
        <Badge variant="outline" className="border-gray-200 text-gray-600">{order.items?.length || 0} items</Badge>
      </td>
      <td className="py-3.5 px-3 font-semibold text-sm text-gray-900 border-gray-300 border">₹{(order.totalAmount || 0).toFixed(2)}</td>
      <td className="py-3.5 px-3 border-gray-300 border">
        <Badge
          className={
            order.paymentStatus === "completed"
              ? "bg-emerald-50 text-emerald-700 border-emerald-100"
              : order.paymentStatus === "failed"
              ? "bg-red-50 text-red-700 border-red-100"
              : "bg-amber-50 text-amber-700 border-amber-100"
          }
        >
          {order.paymentStatus === "completed" ? "Completed" : order.paymentStatus === "failed" ? "Failed" : "Pending"}
        </Badge>
      </td>
      <td className="py-3.5 px-3 border-gray-300 border">
        <Badge
          variant={order.paymentMethod === "cod" ? "secondary" : order.paymentMethod === "ccavenue" ? "outline" : "default"}
          className={order.paymentMethod !== "cod" && order.paymentMethod !== "ccavenue" ? "bg-emerald-700 hover:bg-emerald-700" : ""}
        >
          {paymentMethodLabel(order.paymentMethod)}
        </Badge>
      </td>
      <td className="py-3.5 px-3 text-xs text-gray-500 border-gray-300 border">₹{(order.totalGstAmount ?? 0).toFixed(2)}</td>
      <td className="py-3.5 px-3 border-gray-300 border">
        {order.needsReview && (
          <Badge
            className="mb-1 bg-amber-50 text-amber-800 border-amber-200 text-xs"
            title={order.reviewNotes?.[order.reviewNotes.length - 1] ?? undefined}
          >
            Needs review
          </Badge>
        )}
        {shipmentFailed(order) ? (
          // Checked first: the reason and Retry matter more than the label below
          <div className="space-y-1 max-w-[220px]">
            <Badge className="bg-red-50 text-red-700 border-red-200 text-xs">Shipment failed</Badge>
            <p className="text-xs text-red-600 line-clamp-2 break-words" title={order.shiprocketError ?? undefined}>
              {shipError[order._id] || order.shiprocketError || "Needs attention"}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleShipOrder(order._id)}
              disabled={shippingId === order._id}
              className="h-7 text-xs"
              title="Create the shipment in Shiprocket again"
            >
              <RotateCw className={`w-3 h-3 mr-1 ${shippingId === order._id ? "animate-spin" : ""}`} />
              Retry
            </Button>
          </div>
        ) : order.awbCode || hasShiprocketShipment(order) ? (
          <div className="space-y-1">
            <Badge className={`text-xs whitespace-nowrap ${order.awbCode ? "bg-blue-50 text-blue-700 border-blue-100" : "bg-gray-50 text-gray-700 border-gray-200"}`}>
              {shippingLabel(order)}
            </Badge>
            {order.awbCode && <p className="text-xs text-gray-400 font-mono">AWB: {order.awbCode}</p>}
            {order.trackingUrl && (
              <a
                href={order.trackingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-emerald-700 hover:underline flex items-center gap-1 hover:bg-emerald-700 hover:text-white border px-2 py-1 rounded-xl"
              >
                Track <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        ) : (
          <Badge variant="outline" className="text-xs text-gray-500 border-gray-200">{shippingLabel(order)}</Badge>
        )}
      </td>
      <td className="py-3.5 px-3 text-xs text-gray-500 border-gray-300 border">
        {/* The saved charge, as on the order confirmation page */}
        {(order.codCharge ?? 0) > 0
          ? `₹${(order.codCharge ?? 0).toFixed(2)}`
          : "—"}
      </td>
      <td className="py-3.5 px-3 border-gray-300 border">
        <CodStatusCell order={order} onAction={(action) => setCodAction({ action, orders: [order] })} />
      </td>
      <td className="py-3.5 px-3 text-xs text-gray-400 border-gray-300 border">
        {order.createdAt ? new Date(order.createdAt).toLocaleDateString() : "—"}
      </td>
      <td className="py-3.5 px-3 border-gray-300 border">
        {order.cancellation && order.cancellation.status !== "none" ? (
          <Badge className={
            order.cancellation.status === "requested" ? "bg-amber-50 text-amber-700 border-amber-100 text-xs" :
            order.cancellation.status === "approved" ? "bg-blue-50 text-blue-700 border-blue-100 text-xs" :
            order.cancellation.status === "completed" ? "bg-rose-50 text-rose-700 border-rose-100 text-xs" :
            "bg-gray-50 text-gray-600 border-gray-100 text-xs"
          }>
            {order.cancellation.type === "return" ? "Return" : "Cancel"} · {order.cancellation.status}
          </Badge>
        ) : <span className="text-xs text-gray-300">—</span>}
      </td>
    </tr>
  ))}
</tbody>
              </table>
            </div>

            {/* ── Pagination ─────────────────────────────────── */}
            {totalPages > 1 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-6 py-4 border-t border-gray-100 bg-gray-50/60">
                <p className="text-xs text-gray-500">
                  Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
                </p>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page === 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="border-gray-200"
                  >
                    Previous
                  </Button>
                  {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                    let n = i + 1
                    if (totalPages > 5) {
                      if (page <= 3) n = i + 1
                      else if (page >= totalPages - 2) n = totalPages - 4 + i
                      else n = page - 2 + i
                    }
                    return (
                      <Button
                        key={n}
                        variant={n === page ? "default" : "outline"}
                        size="sm"
                        onClick={() => setPage(n)}
                        className={n === page ? "bg-emerald-700 hover:bg-emerald-700" : "border-gray-200"}
                      >
                        {n}
                      </Button>
                    )
                  })}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page === totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="border-gray-200"
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
            </>
          )}
        </div>
      </div>

      {/* ── Order Details Modal ──────────────────────────── */}
      {selectedOrder && (
        <Dialog open={showDetails} onOpenChange={setShowDetails}>
          <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl">
            <DialogHeader>
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-emerald-700 flex items-center justify-center shrink-0">
                  <ShoppingBag className="w-4 h-4 text-white" />
                </div>
                <DialogTitle>Order {selectedOrder.orderNumber || selectedOrder._id}</DialogTitle>
              </div>
            </DialogHeader>

            <div className="space-y-5">
              {/* Customer Information */}
              <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3">Customer information</h3>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-xs text-gray-400">Name</p>
                    <p className="font-medium text-sm text-gray-900">{selectedOrder.user?.name || selectedOrder.guestName || "Guest"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-400">Email</p>
                    <p className="font-medium text-sm text-gray-900">{selectedOrder.user?.email || selectedOrder.guestEmail || "N/A"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-400">Phone</p>
                    {/* Prefer this order's own shipping-address phone — the actual
                        contact number captured at checkout — over the linked User
                        record's phone, which is frequently blank (checkout has
                        never written contact info back to the User profile). */}
                    <p className="font-medium text-sm text-gray-900">
                      {selectedOrder.shippingAddress?.phone || selectedOrder.user?.phone || selectedOrder.guestPhone || "N/A"}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-400">Order date</p>
                    <p className="font-medium text-sm text-gray-900">
                      {selectedOrder.createdAt ? new Date(selectedOrder.createdAt).toLocaleDateString() : "N/A"}
                    </p>
                  </div>
                </div>
              </div>

              {/* Order Items */}
              <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3 flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5" />
                  Items ({selectedOrder.items?.length || 0})
                </h3>
                <div className="space-y-2.5">
                  {(selectedOrder.items || []).map((item, idx) => (
                    <div key={idx} className="bg-white p-3 rounded-lg border border-gray-200">
                      <p className="font-medium text-sm text-gray-900">{item.productName || item.product?.name || `Item ${idx + 1}`}</p>
                      {(() => {
                        const sel = item.selectedSize ?? item.product?.sizes?.[0]
                        if (!sel) return null
                        return (
                          <p className="text-xs text-gray-400 mt-1">
                            Size: {sel.size} ({sel.quantity}{sel.unit})
                          </p>
                        )
                      })()}
                      <div className="flex justify-between text-sm mt-2">
                        <span className="text-gray-500">Qty: {item.quantity} × ₹{(item.price || 0).toFixed(2)}</span>
                        <span className="font-medium text-gray-900">₹{((item.quantity || 0) * (item.price || 0)).toFixed(2)}</span>
                      </div>
                      {typeof item.gstPercent === "number" && item.gstPercent > 0 && (
                        <div className="flex justify-between text-xs text-gray-400 mt-1.5 pt-1.5 border-t border-gray-100">
                          <span>Taxable: ₹{(item.taxableValue ?? 0).toFixed(2)} + GST {item.gstPercent}%</span>
                          <span>GST: ₹{(item.gstAmount ?? 0).toFixed(2)}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Shipping Address */}
              {selectedOrder.shippingAddress && (
                <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5" />
                    Shipping address
                    {canEditShippingAddress(selectedOrder) && !editingAddress && (
                      <button
                        type="button"
                        onClick={() => startEditingAddress(selectedOrder)}
                        className="ml-auto normal-case tracking-normal text-xs font-medium text-emerald-700 hover:underline"
                      >
                        Edit
                      </button>
                    )}
                  </h3>
                  {editingAddress ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        saveShippingAddress(selectedOrder._id)
                      }}
                      className="space-y-2 text-sm"
                    >
                      <AddressField label="Name" value={addressForm.name} onChange={(v) => setAddressForm((f) => ({ ...f, name: v }))} />
                      <AddressField label="Phone" value={addressForm.phone} onChange={(v) => setAddressForm((f) => ({ ...f, phone: v }))} />
                      <AddressField
                        label="Address"
                        multiline
                        value={addressForm.address}
                        onChange={(v) => setAddressForm((f) => ({ ...f, address: v }))}
                        hint={
                          <span
                            className={`text-xs ${
                              addressForm.address.trim().length > SHIPROCKET_ADDRESS_MAX ? "text-red-600" : "text-gray-400"
                            }`}
                          >
                            {addressForm.address.trim().length}/{SHIPROCKET_ADDRESS_MAX} — goes on the label as typed; city, state and PIN code
                            are sent separately
                          </span>
                        }
                      />
                      <div className="grid grid-cols-3 gap-3">
                        <AddressField label="City" value={addressForm.city} onChange={(v) => setAddressForm((f) => ({ ...f, city: v }))} />
                        <AddressField label="State" value={addressForm.state} onChange={(v) => setAddressForm((f) => ({ ...f, state: v }))} />
                        <AddressField
                          label="PIN code"
                          value={addressForm.pincode}
                          onChange={(v) => setAddressForm((f) => ({ ...f, pincode: v }))}
                        />
                      </div>
                      {addressError && <p className="text-xs text-red-600">{addressError}</p>}
                      <div className="flex gap-2 pt-1">
                        <Button type="submit" size="sm" disabled={addressSaving} className="bg-emerald-700 hover:bg-emerald-800">
                          {addressSaving ? "Saving…" : "Save address"}
                        </Button>
                        <Button type="button" size="sm" variant="outline" onClick={() => setEditingAddress(false)} disabled={addressSaving}>
                          Cancel
                        </Button>
                      </div>
                      <p className="text-xs text-gray-400">
                        The previous address is kept in the order's review notes. Then use Retry in the orders list to create the shipment.
                      </p>
                    </form>
                  ) : (
                  <div className="space-y-2 text-sm">
                    <div>
                      <p className="text-xs text-gray-400">Name</p>
                      <p className="font-medium text-gray-900">{selectedOrder.shippingAddress.name || "N/A"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-400">Phone</p>
                      <p className="font-medium text-gray-900">{selectedOrder.shippingAddress.phone || "N/A"}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-400">Address</p>
                      <p className="font-medium text-gray-900">
                        {Array.from(
                          new Set(
                            [selectedOrder.shippingAddress.street, selectedOrder.shippingAddress.address].filter(Boolean)
                          )
                        ).join(", ") || "N/A"}
                      </p>
                    </div>
                    <div className="grid grid-cols-3 gap-4">
                      <div>
                        <p className="text-xs text-gray-400">City</p>
                        <p className="font-medium text-gray-900">{selectedOrder.shippingAddress.city || "N/A"}</p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-400">State</p>
                        <p className="font-medium text-gray-900">{selectedOrder.shippingAddress.state || "N/A"}</p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-400">PIN code</p>
                        <p className="font-medium text-gray-900">{selectedOrder.shippingAddress.pincode || selectedOrder.shippingAddress.zipCode || "N/A"}</p>
                      </div>
                    </div>
                  </div>
                  )}
                </div>
              )}

              {/* Payment Information */}
              <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-600 mb-3 flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5" />
                  Payment information
                </h3>

                <div className="space-y-1.5 text-sm mb-4 pb-4 border-b border-gray-200">
  <div className="flex justify-between text-gray-600">
    <span>Taxable value</span>
    <span>₹{(selectedOrder.totalTaxableValue ?? 0).toFixed(2)}</span>
  </div>
  <div className="flex justify-between text-gray-600">
    <span>GST</span>
    <span>₹{(selectedOrder.totalGstAmount ?? 0).toFixed(2)}</span>
  </div>
  {selectedOrder.couponCode && (
    <div className="flex justify-between text-emerald-700">
      <span>Coupon ({selectedOrder.couponCode})</span>
      <span>−₹{(selectedOrder.discountAmount ?? 0).toFixed(2)}</span>
    </div>
  )}
  <div className="flex justify-between text-gray-600">
  <span>{selectedOrder.paymentMethod === SHIPROCKET_CHECKOUT ? "Shipping (Shiprocket)" : "Shipping"}</span>
  <span>₹{(selectedOrder.shippingAmount ?? 0).toFixed(2)}</span>
</div>
{/* Shiprocket's webhook only sends one shipping total — the breakdown on
    these orders is just the schema's zero defaults, so it's not shown. */}
{selectedOrder.shippingBreakdown && selectedOrder.paymentMethod !== SHIPROCKET_CHECKOUT && (
  <div className="pl-3 space-y-1 text-xs text-gray-400 border-l-2 border-gray-200 ml-1">
    <div className="flex justify-between">
      <span>Courier base rate {selectedOrder.shippingBreakdown.courierNameQuoted ? `(${selectedOrder.shippingBreakdown.courierNameQuoted})` : ""}</span>
      <span>₹{(selectedOrder.shippingBreakdown.baseCourierRate ?? 0).toFixed(2)}</span>
    </div>
    <div className="flex justify-between">
      <span>Smart Order fee</span>
      <span>₹{(selectedOrder.shippingBreakdown.smartOrderFee ?? 0).toFixed(2)}</span>
    </div>
    <div className="flex justify-between">
      <span>Rate-drift buffer</span>
      <span>₹{(selectedOrder.shippingBreakdown.rateDriftBuffer ?? 0).toFixed(2)}</span>
    </div>
  </div>
)}
  {(selectedOrder.codCharge ?? 0) > 0 && (
    <div className="flex justify-between text-gray-600">
      <span>COD handling charge</span>
      <span>₹{(selectedOrder.codCharge ?? 0).toFixed(2)}</span>
    </div>
  )}
  <div className="flex justify-between font-semibold text-gray-900 pt-1.5 border-t border-gray-200">
    <span>Total</span>
    <span>₹{(selectedOrder.totalAmount || 0).toFixed(2)}</span>
  </div>
</div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-xs text-gray-600">Payment method</p>
                    <p className="font-medium text-sm text-gray-900">
                      {paymentMethodLabel(selectedOrder.paymentMethod, true)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-600">Payment status</p>
                    <Badge variant="outline" className="border-gray-200 bg-gray-600 text-white mt-0.5 ">{selectedOrder.paymentStatus || "pending"}</Badge>
                  </div>
                  <div>
                    <p className="text-xs text-gray-600">Order status</p>
                    <Badge variant="outline" className="border-gray-200 bg-gray-600 text-white mt-0.5">{selectedOrder.orderStatus || "pending"}</Badge>
                  </div>
                </div>
              </div>

              <CodDetails order={selectedOrder} onAction={(action) => setCodAction({ action, orders: [selectedOrder] })} />

              {selectedOrder.couponDiscrepancy && (
                <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl p-4">
                  <p className="font-semibold uppercase tracking-wide mb-1">⚠️ Coupon discrepancy — needs review</p>
                  <p>{selectedOrder.couponDiscrepancy}</p>
                </div>
              )}

              {/* Shiprocket / Shipping Info */}
              <div className="bg-gray-50 border border-gray-200 p-4 rounded-xl">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3 flex items-center gap-1.5">
                  <Truck className="w-3.5 h-3.5" />
                  Shiprocket
                </h3>
                {shipmentFailed(selectedOrder) && (
                  <div className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                    <p className="font-medium">Shipment not created in Shiprocket</p>
                    <p className="mt-1 break-words">{selectedOrder.shiprocketError || "Needs attention"}</p>
                    <p className="mt-2 text-xs">
                      Fix the shipping address above if needed, then use Retry in the Shipping column of the orders list.
                    </p>
                  </div>
                )}
                <OrderReview
                  key={selectedOrder._id}
                  order={selectedOrder}
                  onResolved={(fields) => {
                    setSelectedOrder((open) => (open?._id === selectedOrder._id ? { ...open, ...fields } : open))
                    fetchOrders()
                  }}
                />
                {selectedOrder.shiprocketOrderId ? (
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <p className="text-xs text-gray-600">Shiprocket order ID</p>
                      <p className="font-medium font-mono text-gray-900">{selectedOrder.shiprocketOrderId}</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-600">Shipment ID</p>
                      <p className="font-medium font-mono text-gray-900">{selectedOrder.shiprocketShipmentId}</p>
                    </div>
                    {selectedOrder.awbCode && (
                      <div>
                        <p className="text-xs text-gray-400">AWB code</p>
                        <p className="font-medium font-mono text-gray-900">{selectedOrder.awbCode}</p>
                      </div>
                    )}
                    {selectedOrder.courierName && (
                      <div>
                        <p className="text-xs text-gray-400">Courier</p>
                        <p className="font-medium text-gray-900">{selectedOrder.courierName}</p>
                      </div>
                    )}
                    {selectedOrder.trackingUrl && (
                      <div className="col-span-2">
                        <p className="text-xs text-gray-400 mb-1">Tracking</p>
                        <a
                          href={selectedOrder.trackingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-emerald-700 hover:underline flex items-center gap-1 text-sm font-medium"
                        >
                          Track shipment <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500">
                    Shipment will be created automatically once payment is confirmed.
                  </p>
                )}
              </div>

              {selectedOrder.cancellation && selectedOrder.cancellation.status !== "none" && (
  <div className="bg-rose-50 border border-rose-200 p-4 rounded-xl">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-rose-700 mb-3">
      {selectedOrder.cancellation.type === "return" ? "Return request" : "Cancellation"}
    </h3>
    <div className="space-y-1.5 text-sm mb-3">
      <p><span className="text-gray-500">Status:</span> <span className="font-medium capitalize">{selectedOrder.cancellation.status}</span></p>
      <p><span className="text-gray-500">Reason:</span> {selectedOrder.cancellation.reason}</p>
      {selectedOrder.cancellation.note && <p><span className="text-gray-500">Note:</span> {selectedOrder.cancellation.note}</p>}
      {selectedOrder.cancellation.requestedAt && (
        <p><span className="text-gray-500">Requested:</span> {new Date(selectedOrder.cancellation.requestedAt).toLocaleString()}</p>
      )}
    </div>
    {selectedOrder.cancellation.status === "requested" && (
      <div className="space-y-2">
        <input type="text" placeholder="Admin note (optional)" value={adminNoteInput}
          onChange={(e) => setAdminNoteInput(e.target.value)}
          className="w-full h-9 px-3 text-sm rounded-lg border border-gray-200" />
        <div className="flex gap-2">
          <Button size="sm" disabled={cancellationActionId === selectedOrder._id}
            onClick={() => handleCancellationAction(selectedOrder._id, "approve")}
            className="bg-emerald-700 hover:bg-emerald-800">Approve</Button>
          <Button size="sm" variant="outline" disabled={cancellationActionId === selectedOrder._id}
            onClick={() => handleCancellationAction(selectedOrder._id, "reject")}
            className="border-gray-200">Reject</Button>
        </div>
      </div>
    )}
    {selectedOrder.cancellation.status === "approved" && (
      <div className="space-y-2">
        <p className="text-xs text-gray-500">Once the item is picked up/returned and refunded, mark complete to close the order.</p>
        <Button size="sm" disabled={cancellationActionId === selectedOrder._id}
          onClick={() => handleCancellationAction(selectedOrder._id, "complete")}
          className="bg-rose-600 hover:bg-rose-700">Mark returned & cancel order</Button>
      </div>
    )}
  </div>
)}

{selectedOrder.cancellation?.refund && selectedOrder.cancellation.refund.status !== "none" && (
  <div className="mt-3 pt-3 border-t border-rose-200 text-sm">
    <span className="text-gray-500">Refund:</span>{" "}
    {selectedOrder.cancellation.refund.status === "success" && (
      <span className="text-emerald-700 font-medium">
        ✅ ₹{(selectedOrder.cancellation.refund.amount ?? 0).toFixed(2)} refunded successfully
      </span>
    )}
    {selectedOrder.cancellation.refund.status === "initiated" && (
      <span className="text-amber-700 font-medium">⏳ Refund initiated, awaiting confirmation</span>
    )}
    {selectedOrder.cancellation.refund.status === "failed" && (
      <span className="text-rose-700 font-medium">
        ⚠️ Refund failed — {selectedOrder.cancellation.refund.failureReason || "check logs"}. Needs manual refund.
      </span>
    )}
    {selectedOrder.cancellation.refund.status === "not_applicable" && (
      <span className="text-gray-500">
        {selectedOrder.paymentStatus === "refunded"
          ? "Payment marked as refunded"
          : {
              yes: "Not refunded automatically. This order was paid, so refund it by hand.",
              unknown: "Not refunded automatically. Check whether the customer paid.",
              no: "No refund needed (no payment collected)",
            }[paymentTaken(selectedOrder)]}
      </span>
    )}
  </div>
)}
            </div>
          </DialogContent>
        </Dialog>
      )}

      {codAction && (
        <CodActionDialog
          action={codAction.action}
          orders={codAction.orders}
          onClose={() => setCodAction(null)}
          onDone={async (message) => {
            setCodAction(null)
            setSelectedIds([])
            setCodMessage(message)
            await fetchOrders()
          }}
        />
      )}

      {codDialog === "payout" && <CodPayoutDialog onClose={() => setCodDialog(null)} onChanged={fetchOrders} />}
      {codDialog === "unpaid" && <CodUnpaidDialog onClose={() => setCodDialog(null)} />}

      {cancelTarget && (
  <Dialog open={!!cancelTarget} onOpenChange={(open) => { if (!open) { setCancelTarget(null); setCancelReason("") } }}>
    <DialogContent className="max-w-md rounded-2xl">
      <DialogHeader>
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-rose-600 flex items-center justify-center shrink-0">
            <Ban className="w-4 h-4 text-white" />
          </div>
          <DialogTitle>Cancel order {cancelTarget.orderNumber || cancelTarget._id.slice(-6)}?</DialogTitle>
        </div>
      </DialogHeader>

      <div className="space-y-4">
        <p className="text-sm text-gray-600">
          This will mark the order as <span className="font-medium text-gray-900">cancelled</span>,
          cancel its Shiprocket shipment (if any), and can't be undone from here.
        </p>

        {cancelTarget.paymentStatus === "completed" && (
  <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg p-3">
    {cancelTarget.paymentMethod === "ccavenue" ? (
      <>Payment was already collected via CCAvenue. Cancelling will automatically attempt a refund of ₹{cancelTarget.totalAmount.toFixed(2)} to the original payment method.</>
    ) : (
      <>Payment was already collected via {paymentMethodLabel(cancelTarget.paymentMethod)}. Cancelling here does <b>not</b> issue a refund automatically — you'll need to refund manually.</>
    )}
  </div>
)}

        <div>
          <label className="text-xs text-gray-500 mb-1 block">Reason (optional, visible to you only)</label>
          <input
            type="text"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="e.g. Out of stock, customer requested by phone..."
            className="w-full h-9 px-3 text-sm rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button
            variant="outline"
            className="border-gray-200"
            onClick={() => { setCancelTarget(null); setCancelReason("") }}
          >
            Keep order
          </Button>
          <Button
            disabled={cancellingId === cancelTarget._id}
            onClick={() => handleAdminCancel(cancelTarget._id)}
            className="bg-rose-600 hover:bg-rose-700"
          >
            {cancellingId === cancelTarget._id ? "Cancelling..." : "Cancel order"}
          </Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
)}

      {/* ── Delete Order Confirmation ────────────────────── */}
      {deleteTarget && (
  <Dialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) { setDeleteTarget(null); setDeleteError(null) } }}>
    <DialogContent className="max-w-md rounded-2xl">
      <DialogHeader>
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-red-600 flex items-center justify-center shrink-0">
            <Trash2 className="w-4 h-4 text-white" />
          </div>
          <DialogTitle>Delete order {deleteTarget.orderNumber || deleteTarget._id.slice(-6)}?</DialogTitle>
        </div>
      </DialogHeader>

      <div className="space-y-4">
        <p className="text-sm text-gray-600">
          This permanently removes the order record from the database. Unlike Cancel, this does{" "}
          <span className="font-medium text-gray-900">not</span> change order status, refund the customer, or
          touch Shiprocket — it just deletes the row. <span className="font-medium text-gray-900">This cannot be undone.</span>
        </p>

        {deleteError && (
          <div className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg p-3">
            {deleteError}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button
            variant="outline"
            className="border-gray-200"
            onClick={() => { setDeleteTarget(null); setDeleteError(null) }}
          >
            Cancel
          </Button>
          <Button
            disabled={deletingId === deleteTarget._id}
            onClick={() => handleDeleteOrder(deleteTarget._id)}
            className="bg-red-600 hover:bg-red-700"
          >
            {deletingId === deleteTarget._id ? "Deleting..." : "Delete order"}
          </Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
)}
    </main>
  )
}