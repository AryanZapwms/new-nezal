// app/api/admin/orders/cod-payout/undo/route.ts
//
// Admin only: undoes one COD payout upload, { uploadId }. Orders that changed
// since are left as they are and listed in the answer.
import { NextRequest, NextResponse } from "next/server"
import mongoose from "mongoose"
import { getAdminUser } from "@/lib/admin-check"
import { undoPayoutUpload } from "@/lib/cod-payout"

export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const body = await req.json().catch(() => null)
  const uploadId = body?.uploadId
  if (typeof uploadId !== "string" || !mongoose.isObjectIdOrHexString(uploadId)) {
    return NextResponse.json({ error: "Invalid upload" }, { status: 400 })
  }
  try {
    const result = await undoPayoutUpload(uploadId.toLowerCase(), admin.email)
    if (!result) return NextResponse.json({ error: "Upload not found" }, { status: 404 })
    return NextResponse.json(result)
  } catch (error) {
    console.error("Undoing a COD payout upload failed:", error)
    return NextResponse.json({ error: "Something went wrong. Try the undo again." }, { status: 500 })
  }
}
