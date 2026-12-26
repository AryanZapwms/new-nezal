// lib/sales.ts
//
// Which orders count as sales on the admin dashboard, and where their money is.
import { COD_ORDER_FILTER, codStateOf, type CodOrderFields, type CodState } from "@/lib/cod-status"

export interface SalesOrderFields extends CodOrderFields {
  totalAmount?: number | null
  orderStatus?: string | null
  shippingStatus?: string | null
  cancellation?: { status?: string | null; type?: string | null } | null
}

/** Why an order is not a sale. "unpaid": an online payment that was never completed. */
export type LeftOut = "cancelled" | "returned" | "failed" | "unpaid"

const RETURNING = ["rto_initiated", "rto_delivered"]

/** null for a sale. Keep SALES_FILTER below in step. */
export function leftOutOfSales(order: SalesOrderFields): LeftOut | null {
  const cancellation = order.cancellation?.status === "completed" ? order.cancellation.type : undefined
  if (cancellation === "return" || RETURNING.includes(order.shippingStatus ?? "") || order.paymentStatus === "refunded") return "returned"
  if (cancellation !== undefined || order.orderStatus === "cancelled" || order.shippingStatus === "cancelled") return "cancelled"
  if (order.codTracking?.status === "returned") return "returned"
  if (order.paymentStatus === "failed") return "failed"
  return codStateOf(order) || order.paymentStatus === "completed" ? null : "unpaid"
}

/** leftOutOfSales(order) === null, as a database filter. */
export const SALES_FILTER = {
  $and: [
    { orderStatus: { $ne: "cancelled" } },
    { paymentStatus: { $nin: ["failed", "refunded"] } },
    { shippingStatus: { $nin: ["cancelled", ...RETURNING] } },
    { "cancellation.status": { $ne: "completed" } },
    { "codTracking.status": { $ne: "returned" } },
    { $or: [COD_ORDER_FILTER, { paymentStatus: "completed" }] },
  ],
}

type Sum = { orders: number; amount: number }
const zero = (): Sum => ({ orders: 0, amount: 0 })

/** Totals for a set of orders. sales = prepaid + codReceived + codDue + codNotSet, to the paisa. */
export function summarizeSales(orders: SalesOrderFields[]) {
  const totals = {
    placed: zero(),
    sales: zero(),
    prepaid: zero(),
    codReceived: zero(),
    codDue: zero(),
    codNotSet: zero(),
    leftOut: { cancelled: zero(), returned: zero(), failed: zero(), unpaid: zero() } as Record<LeftOut, Sum>,
  }
  const add = (sum: Sum, amount: number) => {
    sum.orders += 1
    // In whole paise, so adding thousands of amounts can't drift
    sum.amount = (Math.round(sum.amount * 100) + Math.round(amount * 100)) / 100
  }
  for (const order of orders) {
    const amount = order.totalAmount ?? 0
    add(totals.placed, amount)
    const reason = leftOutOfSales(order)
    if (reason) {
      add(totals.leftOut[reason], amount)
      continue
    }
    add(totals.sales, amount)
    const cod: CodState | null = codStateOf(order)
    add(
      cod === null ? totals.prepaid : cod === "received" ? totals.codReceived : cod === "not_set" ? totals.codNotSet : totals.codDue,
      amount
    )
  }
  return totals
}
