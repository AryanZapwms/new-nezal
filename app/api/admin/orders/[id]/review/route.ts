// app/api/admin/orders/[id]/review/route.ts
//
// Admin only: marks a "Needs review" order as resolved, with a note.
//   { note, reasons: the reviewNotes the admin was shown }
// The reasons move to reviewHistory with the note, who and when, so a later
// flag starts clean. Changes nothing else on the order.
import { NextRequest, NextResponse } from "next/server"
import mongoose from "mongoose"
import { getAdminUser } from "@/lib/admin-check"
import { Order } from "@/lib/models/order"
import { REVIEW_NOTE_MAX } from "@/lib/order-review"

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const answer = (error: string, status: number) => NextResponse.json({ error }, { status })
  const { id } = await params
  if (!mongoose.isObjectIdOrHexString(id)) return answer("Order not found", 404)

  const body = await req.json().catch(() => null)
  const note = typeof body?.note === "string" ? body.note.trim() : ""
  if (!note) return answer("Write a note about how this was resolved", 400)
  if (note.length > REVIEW_NOTE_MAX) return answer(`The note can have at most ${REVIEW_NOTE_MAX} characters`, 400)
  const reasons: unknown = body.reasons
  if (!Array.isArray(reasons) || !reasons.every((reason) => typeof reason === "string")) return answer("Invalid request", 400)

  try {
    // Only what the admin saw is resolved: a reason added since then stops it
    const resolved: any = await Order.findOneAndUpdate(
      { _id: id, needsReview: true, reviewNotes: reasons.length ? { $eq: reasons } : { $in: [null, []] } } as any,
      {
        $set: { needsReview: false, reviewNotes: [] },
        $push: { reviewHistory: { reasons, note, by: admin.email, at: new Date() } },
      } as any,
      { returnDocument: "after", projection: { needsReview: 1, reviewNotes: 1, reviewHistory: 1 } }
    ).lean()

    if (!resolved) {
      const order: any = await Order.findById(id).select("needsReview").lean()
      if (!order) return answer("Order not found", 404)
      return answer(
        order.needsReview
          ? "This order has a new review reason. Refresh and read it first."
          : "This order was already resolved. Refresh to see the note.",
        409
      )
    }

    return NextResponse.json({
      success: true,
      needsReview: resolved.needsReview,
      reviewNotes: resolved.reviewNotes,
      reviewHistory: resolved.reviewHistory,
    })
  } catch (error) {
    console.error(`Resolving the review of order ${id} failed:`, error)
    return answer("Failed to save", 500)
  }
}
