// app/api/admin/orders/cod-status/route.ts
//
// Admin only: confirms that Shiprocket paid us for COD orders, for one or many
// at a time, or takes that back. Changes nothing but codTracking.
//   { action: "receive", orderIds, date: "YYYY-MM-DD", reference? }
//   { action: "undo", orderIds }
// Answers with the orders updated and, for the others, why not.
import { NextRequest, NextResponse } from "next/server"
import mongoose from "mongoose"
import { getAdminUser } from "@/lib/admin-check"
import { markCodReceived, undoCodReceived } from "@/lib/cod-tracking"
import { indiaDay, parseDay } from "@/lib/india-time"

const MAX_ORDERS = 500
const MAX_REFERENCE = 100

export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const bad = (error: string) => NextResponse.json({ error }, { status: 400 })
  const body = await req.json().catch(() => null)
  const ids = body?.orderIds
  if (!Array.isArray(ids) || !ids.length) return bad("Choose at least one order")
  if (ids.length > MAX_ORDERS) return bad(`Choose at most ${MAX_ORDERS} orders at a time`)
  if (!ids.every((id) => typeof id === "string" && mongoose.isObjectIdOrHexString(id))) return bad("Invalid order id")
  const orderIds = [...new Set(ids.map((id: string) => id.toLowerCase()))]

  try {
    if (body.action === "undo") {
      return NextResponse.json(await undoCodReceived({ orderIds, admin: admin.email }))
    }
    if (body.action !== "receive") return bad("Invalid action")

    const day = parseDay(body.date)
    if (!day) return bad("Enter the date the money was received")
    if (day > indiaDay(new Date())) return bad("The date can't be in the future")
    if (body.reference != null && typeof body.reference !== "string") return bad("Invalid reference")
    const reference = (body.reference ?? "").trim()
    if (reference.length > MAX_REFERENCE) return bad(`The reference can have at most ${MAX_REFERENCE} characters`)

    return NextResponse.json(await markCodReceived({ orderIds, day, reference: reference || null, admin: admin.email }))
  } catch (error) {
    console.error("COD status update failed:", error)
    return NextResponse.json({ error: "Failed to update the COD status" }, { status: 500 })
  }
}
