import mongoose from "mongoose"
import { connectDB } from "@/lib/db"
import { Order } from "@/lib/models/order"
import { Product } from "@/lib/models/product"
import { User } from "@/lib/models/user"
import { realUserFilter } from "@/lib/imported-users"
import { Company } from "@/lib/models/company"
import { Review } from "@/lib/models/review"
import "@/lib/models/category"
import { authOptions } from "@/app/api/auth/[...nextauth]/route"
import { getServerSession } from "next-auth"
import { type NextRequest, NextResponse } from "next/server"
import { chartPoints, parsePeriod } from "@/lib/dashboard-period"
import { toIndiaClock } from "@/lib/india-time"
import { leftOutOfSales, SALES_FILTER, summarizeSales } from "@/lib/sales"

// Everything about orders covers the chosen period, by the day the order was
// placed in India (lib/dashboard-period.ts). "Sales" are the orders that
// lib/sales.ts counts. Stock, products, users and reviews are all time, and
// the dashboard labels them so.

const ORDER_FIELDS =
  "orderNumber createdAt user guestEmail guestName shippingAddress.name shippingAddress.state shippingAddress.city " +
  "items.product items.quantity items.price totalAmount paymentMethod paymentStatus orderStatus shippingStatus " +
  "shiprocketPaymentType codCharge codTracking.status cancellation.status cancellation.type"

// One key per customer. Guest orders (e.g. Shiprocket checkout) have no
// `user`, so they're keyed by their normalized email instead — otherwise every
// guest collapses into one group. customerKey is the same rule for a loaded order.
const CUSTOMER_KEY = {
  $ifNull: [
    { $toString: "$user" },
    { $concat: ["guest:", { $toLower: { $trim: { input: { $ifNull: ["$guestEmail", "unknown"] } } } }] },
  ],
}
const customerKey = (order: any): string =>
  order.user ? String(order.user) : `guest:${(order.guestEmail ?? "unknown").trim().toLowerCase()}`

const growthPercent = (now: number, before: number) => (before ? ((now - before) / before) * 100 : null)

export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions)

    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    await connectDB()

    const user = await User.findOne({ email: session.user.email })

    if (!user || user.role !== "admin") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const period = parsePeriod(searchParams.get("range"), searchParams.get("start"), searchParams.get("end"))
    if (!period) {
      return NextResponse.json({ error: "Unknown period" }, { status: 400 })
    }
    const { start, end, previousStart } = period

    const [bothPeriods, firstOrders, products, companyDocs, totalUsers, satisfactionAgg, productRatings, topReviews] =
      await Promise.all([
        Order.find({ createdAt: { $gte: previousStart, $lt: end } }).select(ORDER_FIELDS).sort({ createdAt: -1 }).lean<any[]>(),
        // When each customer first bought, to tell new from returning
        Order.aggregate([
          { $match: { $and: [SALES_FILTER, { createdAt: { $lt: end } }] } },
          { $group: { _id: CUSTOMER_KEY, first: { $min: "$createdAt" } } },
        ]),
        Product.find()
          .select("name stock price company category image slug isActive")
          .populate("company", "name slug logo")
          .populate("category", "name")
          .lean<any[]>(),
        Company.find({ isActive: true }).select("name slug logo").lean<any[]>(),
        // Registered customers only: review-import placeholders (lib/imported-users.ts)
        // and Fastrr checkout customers (lib/fastrr-customers.ts) are left out.
        User.countDocuments({ role: "user", ...realUserFilter(), source: { $ne: "fastrr" } }),
        Review.aggregate([{ $group: { _id: "$company", averageRating: { $avg: "$rating" }, totalReviews: { $sum: 1 } } }]),
        Review.aggregate([{ $group: { _id: "$product", averageRating: { $avg: "$rating" }, reviewCount: { $sum: 1 } } }]),
        Review.find().sort({ createdAt: -1 }).limit(5).populate("product", "name").populate("company", "name slug logo").lean<any[]>(),
      ])

    const orders = bothPeriods.filter((order) => order.createdAt >= start)
    const previousOrders = bothPeriods.filter((order) => order.createdAt < start)
    const sales = orders.filter((order) => !leftOutOfSales(order))
    const previousSales = previousOrders.filter((order) => !leftOutOfSales(order))
    const totals = summarizeSales(orders)
    const previousTotals = summarizeSales(previousOrders)
    const productById = new Map<string, any>(products.map((product) => [String(product._id), product]))

    // ── Orders and sales over time ────────────────────────
    const chart = chartPoints(period)
    const trend = new Map(chart.points.map((point) => [point.key, { ...point, revenue: 0, orders: 0 }]))
    const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, revenue: 0 }))
    const weekday = Array.from({ length: 7 }, (_, day) => ({ weekday: day, orders: 0, revenue: 0 }))
    const customers = new Map<string, { orders: number; revenue: number; name?: string; email?: string }>()
    const states = new Map<
      string,
      { state: string; orders: number; revenue: number; cities: Map<string, { city: string; orders: number; revenue: number }> }
    >()

    for (const order of sales) {
      const amount = order.totalAmount ?? 0
      const clock = toIndiaClock(order.createdAt)
      for (const slot of [trend.get(chart.keyOf(order.createdAt)), hourly[clock.getUTCHours()], weekday[clock.getUTCDay()]]) {
        if (!slot) continue
        slot.orders += 1
        slot.revenue += amount
      }

      const key = customerKey(order)
      const customer = customers.get(key) ?? {
        orders: 0,
        revenue: 0,
        name: order.guestName || order.shippingAddress?.name,
        email: order.guestEmail,
      }
      customer.orders += 1
      customer.revenue += amount
      customers.set(key, customer)

      const stateName = order.shippingAddress?.state?.trim()
      if (stateName) {
        const state = states.get(stateName.toLowerCase()) ?? { state: stateName, orders: 0, revenue: 0, cities: new Map() }
        state.orders += 1
        state.revenue += amount
        states.set(stateName.toLowerCase(), state)
        const cityName = order.shippingAddress?.city?.trim()
        if (cityName) {
          const city = state.cities.get(cityName.toLowerCase()) ?? { city: cityName, orders: 0, revenue: 0 }
          city.orders += 1
          city.revenue += amount
          state.cities.set(cityName.toLowerCase(), city)
        }
      }
    }

    // ── Products, companies and categories ────────────────
    // Their revenue is the price of the products (price × quantity). Delivery,
    // COD charges and discounts belong to the whole order, not to a product.
    const productLines = (list: any[]) => {
      const byProduct = new Map<string, { product: any; units: number; revenue: number }>()
      const byCompany = new Map<string, { company: any; units: number; revenue: number; orders: Set<string>; trend: Map<string, number> }>()
      const byCategory = new Map<string, { categoryName: string; companyId: string; companyName: string; revenue: number; units: number; orders: Set<string> }>()
      for (const order of list) {
        const orderId = String(order._id)
        for (const item of order.items ?? []) {
          const quantity = item.quantity ?? 0
          const product = productById.get(String(item.product))
          if (!quantity || !product?.company) continue
          const revenue = (item.price ?? product.price ?? 0) * quantity
          const companyId = String(product.company._id)

          const line = byProduct.get(String(product._id)) ?? { product, units: 0, revenue: 0 }
          line.units += quantity
          line.revenue += revenue
          byProduct.set(String(product._id), line)

          const company = byCompany.get(companyId) ?? { company: product.company, units: 0, revenue: 0, orders: new Set(), trend: new Map() }
          company.units += quantity
          company.revenue += revenue
          company.orders.add(orderId)
          const point = chart.keyOf(order.createdAt)
          company.trend.set(point, (company.trend.get(point) ?? 0) + revenue)
          byCompany.set(companyId, company)

          if (product.category) {
            const categoryId = String(product.category._id)
            const category = byCategory.get(categoryId) ?? {
              categoryName: product.category.name ?? "Unknown",
              companyId,
              companyName: product.company.name,
              revenue: 0,
              units: 0,
              orders: new Set(),
            }
            category.revenue += revenue
            category.units += quantity
            category.orders.add(orderId)
            byCategory.set(categoryId, category)
          }
        }
      }
      return { byProduct, byCompany, byCategory }
    }
    const current = productLines(sales)
    const previous = productLines(previousSales)

    const ratings = new Map(productRatings.map((rating) => [String(rating._id), rating]))
    const topProducts = [...current.byProduct.entries()]
      .map(([id, { product, units, revenue }]) => {
        const rating = ratings.get(id)
        return {
          id,
          name: product.name,
          slug: product.slug,
          image: product.image,
          company: { id: String(product.company._id), name: product.company.name, slug: product.company.slug, logo: product.company.logo },
          unitsSold: units,
          revenue,
          growth: growthPercent(revenue, previous.byProduct.get(id)?.revenue ?? 0),
          averageRating: rating ? Number((rating.averageRating ?? 0).toFixed(1)) : null,
          reviewCount: rating?.reviewCount ?? 0,
        }
      })
      .sort((a, b) => b.unitsSold - a.unitsSold || b.revenue - a.revenue)

    const companies = [...current.byCompany.entries()]
      .map(([companyId, stats]) => ({
        companyId,
        name: stats.company.name,
        slug: stats.company.slug,
        logo: stats.company.logo,
        revenue: stats.revenue,
        orders: stats.orders.size,
        averageOrderValue: stats.revenue / stats.orders.size,
        growth: growthPercent(stats.revenue, previous.byCompany.get(companyId)?.revenue ?? 0),
        trend: chart.points.map((point) => ({ ...point, revenue: stats.trend.get(point.key) ?? 0 })),
      }))
      .sort((a, b) => b.revenue - a.revenue)
    const productRevenue = companies.reduce((sum, company) => sum + company.revenue, 0)

    const categoryPerformance = [...current.byCategory.values()]
      .map((category) => ({ ...category, orders: category.orders.size }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10)

    // ── Customers ─────────────────────────────────────────
    const newCustomers = firstOrders.filter((customer) => customer.first >= start).length
    const averageSpend = customers.size ? totals.sales.amount / customers.size : 0
    const topCustomerRows = [...customers.entries()].sort((a, b) => b[1].revenue - a[1].revenue).slice(0, 10)

    const inPeriod = orders.slice(0, 10)
    const userIds = [...topCustomerRows.map(([key]) => key), ...inPeriod.map((order) => String(order.user ?? ""))].filter((id) =>
      mongoose.isObjectIdOrHexString(id),
    )
    const userDocs = await User.find({ _id: { $in: userIds } }).select("name email").lean<any[]>()
    const userById = new Map(userDocs.map((doc) => [String(doc._id), doc]))

    const averageOrderValue = totals.sales.orders ? totals.sales.amount / totals.sales.orders : 0
    const previousAverageOrderValue = previousTotals.sales.orders ? previousTotals.sales.amount / previousTotals.sales.orders : 0
    const averageOrderValueChange = growthPercent(averageOrderValue, previousAverageOrderValue)

    // ── Payment methods and order status ──────────────────
    const methods = new Map<string, { method: string; orders: number; salesOrders: number; revenue: number }>()
    const statuses = new Map<string, number>()
    for (const order of orders) {
      const method = order.paymentMethod || "other"
      const stats = methods.get(method) ?? { method, orders: 0, salesOrders: 0, revenue: 0 }
      stats.orders += 1
      if (!leftOutOfSales(order)) {
        stats.salesOrders += 1
        stats.revenue += order.totalAmount ?? 0
      }
      methods.set(method, stats)
      const status = order.orderStatus || "pending"
      statuses.set(status, (statuses.get(status) ?? 0) + 1)
    }

    const geographyStates = [...states.values()]
      .map((state) => ({ ...state, cities: [...state.cities.values()].sort((a, b) => b.revenue - a.revenue) }))
      .sort((a, b) => b.revenue - a.revenue)

    // ── All time: stock and reviews ───────────────────────
    const companyMap = new Map<string, any>(companyDocs.map((company) => [String(company._id), company]))
    const satisfactionByCompany = satisfactionAgg.map((item) => {
      const company = companyMap.get(String(item._id))
      return {
        companyId: item._id?.toString() ?? "",
        name: company?.name ?? "Unknown",
        slug: company?.slug ?? "",
        logo: company?.logo,
        averageRating: Number(item.averageRating?.toFixed(1) ?? 0),
        totalReviews: item.totalReviews,
      }
    })
    const satisfactionLookup = new Map(satisfactionByCompany.map((item) => [item.companyId, item]))
    const totalReviews = satisfactionByCompany.reduce((sum, item) => sum + item.totalReviews, 0)
    const weightedRating = satisfactionByCompany.reduce((sum, item) => sum + item.averageRating * item.totalReviews, 0)

    const summary = {
      inStock: 0, inStockValue: 0, lowStock: 0, lowStockValue: 0,
      outOfStock: 0, outOfStockValue: 0, overStock: 0, overStockValue: 0,
    }
    const needAttention: any[] = []
    const companyProducts = new Map<string, any>()
    for (const product of products) {
      const stock = product.stock ?? 0
      const value = stock * (product.price ?? 0)
      const level = stock <= 0 ? "outOfStock" : stock < 10 ? "lowStock" : "inStock"
      summary[level] += 1
      summary[`${level}Value`] += value
      if (level !== "inStock") needAttention.push(product)
      if (stock > 50) {
        summary.overStock += 1
        summary.overStockValue += value
      }

      const companyId = product.company?._id?.toString()
      if (!companyId) continue
      const metrics = companyProducts.get(companyId) ?? {
        companyId,
        name: product.company.name ?? "Unknown",
        slug: product.company.slug ?? "",
        logo: product.company.logo,
        totalProducts: 0, activeProducts: 0, inactiveProducts: 0,
        outOfStock: 0, lowStock: 0, overStock: 0, totalInventoryValue: 0,
        averageRating: satisfactionLookup.get(companyId)?.averageRating ?? 0,
        totalReviews: satisfactionLookup.get(companyId)?.totalReviews ?? 0,
      }
      metrics.totalProducts += 1
      metrics[product.isActive ? "activeProducts" : "inactiveProducts"] += 1
      if (level !== "inStock") metrics[level] += 1
      if (stock > 50) metrics.overStock += 1
      metrics.totalInventoryValue += value
      companyProducts.set(companyId, metrics)
    }

    return NextResponse.json({
      overview: {
        ...totals,
        previousSales: previousTotals.sales,
        // All time
        totalProducts: products.filter((product) => product.isActive).length,
        totalUsers,
      },
      filters: { firstDay: period.firstDay, lastDay: period.lastDay, days: period.days, chartStep: chart.step },
      companyPerformance: {
        companies,
        totalRevenue: productRevenue,
        totalOrders: totals.sales.orders,
        averageOrderValue,
        averageOrderValueChange,
        marketShare: companies.map(({ companyId, name, slug, logo, revenue }) => ({
          companyId, name, slug, logo, revenue,
          share: productRevenue ? (revenue / productRevenue) * 100 : 0,
        })),
        rankings: companies.map(({ trend: _trend, ...company }, index) => ({ rank: index + 1, ...company })),
      },
      salesTrend: [...trend.values()],
      topProducts,
      topProductCompanies: [...companyProducts.values()],
      categoryPerformance,
      recentOrders: inPeriod.map((order) => ({
        _id: String(order._id),
        orderNumber: order.orderNumber,
        totalAmount: order.totalAmount,
        paymentStatus: order.paymentStatus,
        createdAt: order.createdAt,
        customerName: userById.get(String(order.user))?.name || order.guestName || order.shippingAddress?.name || "Guest",
      })),
      orderStatusBreakdown: [...statuses.entries()].map(([_id, count]) => ({ _id, count })),
      topCustomers: topCustomerRows.map(([key, customer]) => {
        const guest = key.startsWith("guest:")
        const doc = userById.get(key)
        return {
          userId: key,
          name: guest ? customer.name || "Guest" : doc?.name ?? "Unknown",
          email: (guest ? customer.email : doc?.email) ?? "",
          totalRevenue: customer.revenue,
          totalOrders: customer.orders,
        }
      }),
      customerAnalytics: {
        customers: customers.size,
        newCustomers,
        returningCustomers: customers.size - newCustomers,
        averageOrderValue,
        previousAverageOrderValue,
        averageOrderValueChange,
        highValueCustomers: [...customers.values()].filter((customer) => customer.revenue >= averageSpend).length,
        averageSpend,
      },
      paymentAnalytics: [...methods.values()]
        .map((stats) => ({
          method: stats.method,
          orders: stats.orders,
          revenue: stats.revenue,
          averageOrderValue: stats.salesOrders ? stats.revenue / stats.salesOrders : 0,
          salesRate: (stats.salesOrders / stats.orders) * 100,
        }))
        .sort((a, b) => b.revenue - a.revenue),
      timeAnalytics: { hourly, weekday },
      geography: {
        totalOrders: geographyStates.reduce((sum, state) => sum + state.orders, 0),
        totalRevenue: geographyStates.reduce((sum, state) => sum + state.revenue, 0),
        states: geographyStates,
        topCities: geographyStates
          .flatMap((state) => state.cities.map((city) => ({ ...city, state: state.state })))
          .sort((a, b) => b.revenue - a.revenue)
          .slice(0, 10),
      },
      inventory: {
        summary,
        attention: needAttention
          .sort((a, b) => (a.stock ?? 0) - (b.stock ?? 0))
          .slice(0, 10)
          .map((product) => ({
            id: product._id.toString(),
            name: product.name,
            stock: product.stock ?? 0,
            price: product.price ?? 0,
            company: product.company?.name ?? "",
            slug: product.slug,
            image: product.image,
          })),
      },
      customerSatisfaction: {
        overallRating: totalReviews ? Number((weightedRating / totalReviews).toFixed(1)) : 0,
        totalReviews,
        byCompany: satisfactionByCompany,
        recentFeedback: topReviews.map((review) => ({
          id: review._id.toString(),
          product: { id: review.product?._id?.toString() ?? "", name: review.product?.name ?? "" },
          company: {
            id: review.company?._id?.toString() ?? "",
            name: review.company?.name ?? "",
            slug: review.company?.slug ?? "",
            logo: review.company?.logo,
          },
          rating: review.rating,
          comment: review.comment,
          userName: review.userName,
          createdAt: review.createdAt,
        })),
      },
    })
  } catch (error) {
    console.error("Analytics error:", error)
    return NextResponse.json({ error: "Failed to fetch analytics" }, { status: 500 })
  }
}
