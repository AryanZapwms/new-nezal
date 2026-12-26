// /api/admin/analytics: every order figure follows the chosen period in India
// time, and only real sales count.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest"
import mongoose from "mongoose"
import { NextRequest } from "next/server"
import { Company } from "@/lib/models/company"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { User } from "@/lib/models/user"
import { connectTestDb, disconnectTestDb } from "./setup-db"
import { leftOutOfSales, SALES_FILTER } from "@/lib/sales"
import { chartPoints, parsePeriod } from "@/lib/dashboard-period"
import { parseDay } from "@/lib/india-time"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/app/api/auth/[...nextauth]/route", () => ({ authOptions: {} }))
import { getServerSession } from "next-auth"
import { GET } from "@/app/api/admin/analytics/route"

const signIn = (email: string | null) => vi.mocked(getServerSession).mockResolvedValue(email ? ({ user: { email } } as any) : null)
let product: any
let company: any

beforeAll(async () => {
  await connectTestDb()
})
afterAll(async () => {
  await disconnectTestDb()
})
beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Order.deleteMany({}), Product.deleteMany({}), Company.deleteMany({})])
  await User.create([{ email: "admin@nezal.test", name: "Admin", role: "admin" }, { email: "buyer@nezal.test", name: "Buyer", role: "user" }])
  company = await Company.create({ name: "Fake Co", slug: "fake-co", description: "x" } as any)
  product = await Product.create({ name: "Fake", slug: "fake", price: 100, sku: "F1", stock: 5, company: company._id } as any)
  signIn("admin@nezal.test")
  // Tuesday 15 December 2026, 14:00 in India
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T14:00:00+05:30") })
})
afterEach(() => {
  vi.useRealTimers()
})

let seq = 0
const doc = (india: string, amount: number, fields: Record<string, unknown> = {}) => ({
  orderNumber: `ORD-FAKE-${++seq}`,
  items: [{ product: product._id, quantity: 1, price: amount }],
  totalAmount: amount,
  paymentMethod: "razorpay",
  paymentStatus: "completed",
  orderStatus: "processing",
  shippingStatus: "processing",
  guestEmail: `guest${seq}@nezal.test`,
  shippingAddress: { name: "Fake", city: "Mumbai", state: "Maharashtra" },
  createdAt: new Date(`${india}+05:30`),
  ...fields,
})
// Insert as stored, so an order without a COD status really has none
const add = (...docs: ReturnType<typeof doc>[]) => Order.collection.insertMany(docs as any)
const load = async (query: string) => {
  const res = await GET(new NextRequest(`http://localhost/api/admin/analytics?${query}`))
  return { status: res.status, ...(await res.json()) }
}

const COD = { paymentMethod: "cod", paymentStatus: "pending" }

describe("the period", () => {
  it("cuts today, the last 7 and the last 30 days at midnight in India", async () => {
    await add(
      doc("2026-12-15T23:59:59.999", 1),
      doc("2026-12-15T00:00:00.000", 2),
      doc("2026-12-14T23:59:59.999", 4), // still 18:29 UTC on the 14th
      doc("2026-12-09T00:00:00.000", 8),
      doc("2026-12-08T23:59:59.999", 16),
      doc("2026-11-16T00:00:00.000", 32),
      doc("2026-11-15T23:59:59.999", 64),
      doc("2026-12-16T00:00:00.000", 128),
    )
    const sales = async (query: string) => (await load(query)).overview.sales.amount
    expect(await sales("range=today")).toBe(3)
    expect(await sales("range=7d")).toBe(15)
    expect(await sales("range=30d")).toBe(63)
    expect(await sales("range=3m")).toBe(127)
    // A calendar month, and one day
    expect(await sales("range=custom&start=2026-12-01&end=2026-12-31")).toBe(159)
    expect(await sales("range=custom&start=2026-11-01&end=2026-11-30")).toBe(96)
    expect(await sales("range=custom&start=2026-12-14&end=2026-12-14")).toBe(4)
    expect((await load("range=today")).overview.previousSales.amount).toBe(4)
  })

  it.each(["UTC", "America/New_York", "Asia/Tokyo"])("gives the same answer on a server in %s, just after midnight in India", async (zone) => {
    const before = process.env.TZ
    process.env.TZ = zone
    try {
      vi.setSystemTime(new Date("2026-12-15T00:10:00+05:30")) // still the 14th in UTC
      await add(doc("2026-12-15T00:05:00", 10), doc("2026-12-14T23:55:00", 20))
      const data = await load("range=today")
      expect(data.filters).toMatchObject({ firstDay: "2026-12-15", lastDay: "2026-12-15" })
      expect(data.overview.sales).toEqual({ orders: 1, amount: 10 })
      expect(data.timeAnalytics.hourly.filter((h: any) => h.orders)).toEqual([{ hour: 0, orders: 1, revenue: 10 }])
      expect(data.timeAnalytics.weekday.filter((d: any) => d.orders)).toEqual([{ weekday: 2, orders: 1, revenue: 10 }])
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })

  it("rejects a period it doesn't know instead of showing another one", async () => {
    for (const query of ["range=week", "range=constructor", "range=custom", "range=custom&start=2026-02-31&end=2026-03-01", "range=custom&start=1900-01-01&end=2026-01-01"]) {
      expect((await load(query)).status, query).toBe(400)
    }
    expect((await load("")).filters.days).toBe(90)
    expect(parseDay("2028-02-29")).toBe("2028-02-29")
    expect(parseDay("2026-02-29")).toBeNull()
  })

  it("changes every order figure", async () => {
    const buyer = await User.findOne({ email: "buyer@nezal.test" })
    await add(
      doc("2026-12-15T10:00:00", 100, { user: buyer!._id, guestEmail: undefined }),
      doc("2026-12-12T10:00:00", 200, { ...COD, orderStatus: "shipped", shippingAddress: { name: "B", city: "Pune", state: "Goa" }, codTracking: { status: "to_collect" } }),
      doc("2026-10-01T10:00:00", 400, { user: buyer!._id, guestEmail: undefined, orderStatus: "delivered", paymentMethod: "ccavenue" }),
    )
    const [today, week, months] = [await load("range=today"), await load("range=7d"), await load("range=3m")]
    const pick = (d: any) => ({
      placed: d.overview.placed.orders,
      sales: d.overview.sales.amount,
      company: d.companyPerformance.totalRevenue,
      ranking: d.companyPerformance.rankings[0].orders,
      average: d.companyPerformance.averageOrderValue,
      trend: d.salesTrend.reduce((sum: number, p: any) => sum + p.revenue, 0),
      units: d.topProducts[0].unitsSold,
      customers: d.topCustomers.length,
      recent: d.recentOrders.length,
      statuses: d.orderStatusBreakdown.length,
      methods: d.paymentAnalytics.length,
      states: d.geography.states.length,
      hours: d.timeAnalytics.hourly.reduce((sum: number, h: any) => sum + h.orders, 0),
      newCustomers: d.customerAnalytics.newCustomers,
      returning: d.customerAnalytics.returningCustomers,
    })
    expect(pick(today)).toEqual({ placed: 1, sales: 100, company: 100, ranking: 1, average: 100, trend: 100, units: 1, customers: 1, recent: 1, statuses: 1, methods: 1, states: 1, hours: 1, newCustomers: 0, returning: 1 })
    expect(pick(week)).toEqual({ placed: 2, sales: 300, company: 300, ranking: 2, average: 150, trend: 300, units: 2, customers: 2, recent: 2, statuses: 2, methods: 2, states: 2, hours: 2, newCustomers: 1, returning: 1 })
    expect(pick(months)).toEqual({ placed: 3, sales: 700, company: 700, ranking: 3, average: 700 / 3, trend: 700, units: 3, customers: 2, recent: 3, statuses: 3, methods: 3, states: 2, hours: 3, newCustomers: 2, returning: 0 })
    // All time, whatever the period
    for (const d of [today, week, months]) expect([d.overview.totalProducts, d.overview.totalUsers, d.inventory.summary.lowStock]).toEqual([1, 1, 1])
  })

  it("draws hours, days or months, with the empty ones", () => {
    const points = (range: string, from: string | null = null, to: string | null = null) => chartPoints(parsePeriod(range, from, to)!)
    expect(points("today").points).toHaveLength(24)
    expect(points("7d").points.map((p) => p.label)).toEqual(["09 Dec", "10 Dec", "11 Dec", "12 Dec", "13 Dec", "14 Dec", "15 Dec"])
    expect(points("3m").points).toHaveLength(90)
    expect(points("custom", "2025-11-30", "2026-03-01").points.map((p) => p.label)).toHaveLength(92)
    expect(points("custom", "2025-11-30", "2026-03-31").points.map((p) => p.label)).toEqual(["Nov 2025", "Dec 2025", "Jan 2026", "Feb 2026", "Mar 2026"])
    expect(points("1y").keyOf(new Date("2026-11-30T18:30:00Z"))).toBe("2026-12") // midnight in India, 1 December
  })
})

describe("what counts as sales", () => {
  it("leaves out cancelled, failed, returned and unpaid orders, and splits the COD money", async () => {
    const at = "2026-12-15T10:00:00"
    await add(
      doc(at, 1000),
      doc(at, 100.1, { ...COD, codTracking: { status: "to_collect" } }),
      doc(at, 200.2, { ...COD, codTracking: { status: "collected" } }),
      doc(at, 400, { ...COD, codTracking: { status: "received" } }),
      doc(at, 800, COD), // an old order
      doc(at, 50, { paymentMethod: "shiprocket_checkout", shiprocketPaymentType: "cod", paymentStatus: "pending", codTracking: { status: "to_collect" } }),
      doc(at, 7, { ...COD, orderStatus: "cancelled", shippingStatus: "cancelled", codTracking: { status: "returned" } }),
      doc(at, 7, { shippingStatus: "rto_initiated" }),
      doc(at, 7, { ...COD, shippingStatus: "rto_delivered", codTracking: { status: "returned" } }),
      doc(at, 7, { orderStatus: "cancelled", shippingStatus: "cancelled", cancellation: { status: "completed", type: "return" } }),
      doc(at, 7, { paymentStatus: "failed" }),
      doc(at, 7, { paymentStatus: "refunded" }),
      doc(at, 7, { paymentMethod: "ccavenue", paymentStatus: "pending" }),
      doc(at, 7, { paymentMethod: "shiprocket_checkout", shiprocketPaymentType: null, paymentStatus: "pending", orderStatus: "pending" }),
    )
    const { overview, companyPerformance, paymentAnalytics } = await load("range=today")
    expect(overview).toMatchObject({
      placed: { orders: 14 },
      sales: { orders: 6, amount: 2550.3 },
      prepaid: { orders: 1, amount: 1000 },
      codReceived: { orders: 1, amount: 400 },
      codDue: { orders: 3, amount: 350.3 },
      codNotSet: { orders: 1, amount: 800 },
      leftOut: { cancelled: { orders: 1 }, returned: { orders: 4 }, failed: { orders: 1 }, unpaid: { orders: 2 } },
    })
    expect(companyPerformance.totalOrders).toBe(6)
    expect(paymentAnalytics.find((m: any) => m.method === "cod")).toMatchObject({ orders: 6, revenue: 1500.3 })
  })

  it("the database filter and leftOutOfSales agree on every kind of order", async () => {
    const docs = []
    for (const paymentMethod of ["cod", "razorpay", "shiprocket_checkout"])
      for (const paymentStatus of ["pending", "completed", "failed", "refunded"])
        for (const orderStatus of ["processing", "delivered", "cancelled"])
          for (const shippingStatus of ["processing", "delivered", "rto_initiated", "rto_delivered", "cancelled"])
            for (const codStatus of [null, "to_collect", "received", "returned"])
              for (const cancellation of [null, { status: "completed", type: "return" }, { status: "requested", type: "return" }])
                docs.push(doc("2026-12-15T10:00:00", 1, {
                  paymentMethod, paymentStatus, orderStatus, shippingStatus, shiprocketPaymentType: codStatus ? "cod" : null,
                  ...(codStatus && { codTracking: { status: codStatus } }), ...(cancellation && { cancellation }),
                }))
    await add(...docs)
    const matched = new Set((await Order.collection.find(SALES_FILTER as any).toArray()).map((o) => o.orderNumber))
    expect(docs.filter((d: any) => !leftOutOfSales(d)).map((d) => d.orderNumber).sort()).toEqual([...matched].sort())
    expect(matched.size).toBeGreaterThan(20)
  })
})

it("is for admins only", async () => {
  signIn(null)
  expect((await load("range=today")).status).toBe(401)
  signIn("buyer@nezal.test")
  expect((await load("range=today")).status).toBe(403)
})

it("answers quickly with 3,000 orders", async () => {
  const docs = Array.from({ length: 3000 }, (_, i) =>
    doc(`2026-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 15)).padStart(2, "0")}T10:00:00`, 100, i % 2 ? COD : {}))
  await add(...docs)
  vi.useRealTimers()
  const began = performance.now()
  const data = await load("range=custom&start=2026-01-01&end=2026-12-31")
  const time = performance.now() - began
  expect(data.overview.sales).toEqual({ orders: 3000, amount: 300000 })
  console.info(`3,000 orders: ${Math.round(time)} ms`)
  expect(time).toBeLessThan(5000)
})
