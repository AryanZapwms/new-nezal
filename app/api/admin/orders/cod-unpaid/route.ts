// app/api/admin/orders/cod-unpaid/route.ts
//
// Admin only: COD orders collected more than `days` days ago (14 if not given)
// and not received yet, with the total. `format=csv` downloads all of them.
import { NextRequest, NextResponse } from "next/server"
import { getAdminUser } from "@/lib/admin-check"
import { DEFAULT_UNPAID_DAYS, MAX_UNPAID_DAYS } from "@/lib/cod-status"
import { unpaidCodOrders, unpaidCsv } from "@/lib/cod-unpaid"
import { indiaDay } from "@/lib/india-time"

/** On screen; the CSV has them all */
const MAX_SHOWN = 500

export async function GET(req: NextRequest) {
  if (!(await getAdminUser())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const params = new URL(req.url).searchParams
  const given = params.get("days") ?? String(DEFAULT_UNPAID_DAYS)
  const days = /^\d{1,3}$/.test(given) ? Number(given) : NaN
  if (!(days <= MAX_UNPAID_DAYS)) {
    return NextResponse.json({ error: `Enter a number of days from 0 to ${MAX_UNPAID_DAYS}` }, { status: 400 })
  }
  try {
    if (params.get("format") === "csv") {
      const { orders } = await unpaidCodOrders(days)
      return new NextResponse(unpaidCsv(orders), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="unpaid-cod-${days}-days-${indiaDay(new Date())}.csv"`,
          "Cache-Control": "no-store",
        },
      })
    }
    return NextResponse.json(await unpaidCodOrders(days, { limit: MAX_SHOWN }))
  } catch (error) {
    console.error("Loading unpaid COD orders failed:", error)
    return NextResponse.json({ error: "Failed to load the unpaid orders" }, { status: 500 })
  }
}
