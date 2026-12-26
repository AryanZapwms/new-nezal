// lib/cod-unpaid.ts
//
// COD orders whose cash the courier collected more than X days ago, but which
// aren't marked as received: money Shiprocket still owes. Holds no customer
// details, on screen or in the CSV.
import { Order } from "@/lib/models/order"
import { codStateFilter } from "@/lib/cod-status"
import { addDays, countDays, indiaDay, indiaDayStart } from "@/lib/india-time"

export interface UnpaidOrder {
  id: string
  orderNumber: string
  amount: number
  placedOn: string
  /** null for old orders, which were set to Collected without a date */
  collectedOn: string | null
  days: number | null
  awb: string | null
  courier: string | null
}

export async function unpaidCodOrders(days: number, options: { limit?: number; now?: Date } = {}) {
  const today = indiaDay(options.now ?? new Date())
  // Whole days in India, so the list agrees with the number of days it shows
  const before = { $lt: indiaDayStart(addDays(today, -days)) }
  const filter: any = {
    $and: [
      codStateFilter("collected"),
      // Without a date it can't have been collected before it was placed
      { $or: [{ "codTracking.collectedAt": before }, { "codTracking.collectedAt": null, createdAt: before }] },
    ],
  }
  const query = Order.find(filter)
    .select("orderNumber totalAmount createdAt codTracking.collectedAt awbCode courierName")
    .sort({ "codTracking.collectedAt": 1, createdAt: 1 })
  if (options.limit) query.limit(options.limit)
  const [found, totals] = await Promise.all([
    query.lean<any[]>(),
    Order.aggregate([{ $match: filter }, { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: "$totalAmount" } } }]),
  ])
  const orders = found.map((order): UnpaidOrder => {
    const collectedOn = order.codTracking.collectedAt ? indiaDay(order.codTracking.collectedAt) : null
    return {
      id: String(order._id),
      orderNumber: order.orderNumber,
      amount: order.totalAmount,
      placedOn: indiaDay(order.createdAt),
      collectedOn,
      days: collectedOn && countDays(collectedOn, today) - 1,
      awb: order.awbCode || null,
      courier: order.courierName || null,
    } as UnpaidOrder
  })
  return { days, count: (totals[0]?.count ?? 0) as number, amount: Math.round((totals[0]?.amount ?? 0) * 100) / 100, orders }
}

export function unpaidCsv(orders: UnpaidOrder[]): string {
  const cell = (value: string | number | null) => {
    if (typeof value === "number") return String(value)
    // A leading = + - or @ would run as a formula in Excel
    const text = (value ?? "").replace(/^(?=[=+\-@\t\r])/, "'")
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const lines: (string | number | null)[][] = [
    ["Order number", "Order Id", "AWB", "Courier", "Placed on", "Collected on", "Days since collected", "Amount (Rs)"],
    ...orders.map((o) => [o.orderNumber, o.id, o.awb, o.courier, o.placedOn, o.collectedOn ?? "Not known", o.days, o.amount]),
  ]
  // The mark at the start tells Excel the file is UTF-8
  return "\uFEFF" + lines.map((line) => line.map(cell).join(",")).join("\r\n") + "\r\n"
}
