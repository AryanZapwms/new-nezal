// app/api/rituals/route.ts
//
// GET  /api/rituals          -> list all active rituals (for homepage cards)
// POST /api/rituals          -> create a new ritual (admin)

import { NextRequest, NextResponse } from "next/server"
import { connectDB } from "@/lib/db"
import { Ritual } from "@/lib/models/ritual"
import { Product } from "@/lib/models/product"
import { getRituals } from "@/lib/home-sections"
import { isAdmin } from "@/lib/admin-check"
import { invalidProducts, parseRitualOptions, type RitualProductOption } from "@/lib/ritual-products"

export async function GET(req: NextRequest) {
  try {
    await connectDB()

    const includeInactive = req.nextUrl.searchParams.get("all") === "true" && (await isAdmin())
    // Shared with the home page's server render — see lib/home-sections.ts
    const rituals = await getRituals({ includeInactive })

    return NextResponse.json({ rituals })
  } catch (error) {
    console.error("[rituals] GET error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    await connectDB()
    const body = await req.json()

    if (!body.name || !body.slug) {
      return NextResponse.json({ error: "Name and slug are required" }, { status: 400 })
    }

    const existing = await Ritual.findOne({ slug: body.slug })
    if (existing) {
      return NextResponse.json({ error: "A ritual with this slug already exists" }, { status: 409 })
    }

    const idError = invalidProducts(body.products)
    if (idError) return NextResponse.json({ error: idError }, { status: 400 })

    // A size and card image per product (lib/ritual-products.ts)
    let productOptions: RitualProductOption[] | undefined
    if (body.productOptions !== undefined) {
      const picked = await Product.find({ _id: { $in: body.products || [] } }).select("name sizes").lean()
      const parsed = parseRitualOptions(body.productOptions, picked as any[])
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
      productOptions = parsed.options
    }

    const ritual = await Ritual.create({
      name: body.name,
      slug: body.slug,
      tagline: body.tagline || "",
      description: body.description || "",
      heroImage: body.heroImage || "",
      color: body.color || "#F3F5EF",
      steps: body.steps || [],
      idealFor: body.idealFor || [],
      products: body.products || [],
      ...(productOptions?.length ? { productOptions } : {}),
      sortOrder: body.sortOrder ?? 0,
      isActive: body.isActive ?? true,
    })

    return NextResponse.json({ ritual }, { status: 201 })
  } catch (error) {
    console.error("[rituals] POST error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}