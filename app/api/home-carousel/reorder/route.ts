// app/api/home-carousel/reorder/route.ts
import { connectDB } from "@/lib/db"
import { HomeBanner } from "@/lib/models/homeBanner"
import { NextResponse } from "next/server"
import { isAdmin } from "@/lib/admin-check"
import { revalidatePath } from "next/cache"

// body: { order: [{ id: string, order: number }, ...] }
export async function POST(request: Request) {
  try {
    if (!(await isAdmin())) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    await connectDB()
    const { order } = await request.json()

    if (!Array.isArray(order)) {
      return NextResponse.json({ error: "order must be an array" }, { status: 400 })
    }

    await Promise.all(
      order.map((item: { id: string; order: number }) =>
        HomeBanner.findByIdAndUpdate(item.id, { order: item.order })
      )
    )

    revalidatePath("/")

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("Error reordering banners:", error)
    return NextResponse.json({ error: "Failed to reorder banners" }, { status: 500 })
  }
}