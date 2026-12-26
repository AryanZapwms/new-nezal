// app/api/rituals/[slug]/route.ts
//
// GET    /api/rituals/[slug]   -> single ritual with populated products + steps (public ritual page)
// PUT    /api/rituals/[slug]   -> update a ritual (admin)
// DELETE /api/rituals/[slug]   -> delete a ritual (admin)

import { NextRequest, NextResponse } from "next/server"
import { connectDB } from "@/lib/db"
import { Ritual } from "@/lib/models/ritual"
import { Product } from "@/lib/models/product"
import { getActiveFlashSaleMap } from "@/lib/flashSale"
import { isAdmin } from "@/lib/admin-check"
import { applyRitualOptions, invalidProducts, parseRitualOptions, type RitualProductOption } from "@/lib/ritual-products"

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    await connectDB()
    const { slug } = await params

    const ritual = await Ritual.findOne({ slug, isActive: true })
      .populate({
        path: "products",
        select: "name slug price discountPrice salePercentage image images variantLabel skinTypes concerns keyIngredients sizes stock company productTag productTagText productTagStyle",
        populate: { path: "company", select: "name slug" },
      })
      .populate({
        path: "steps.productId",
        select: "name slug image",
      })
      .lean()

    if (!ritual) {
      return NextResponse.json({ error: "Ritual not found" }, { status: 404 })
    }

    // Sizes and card images chosen for this ritual, priced here. Rituals
    // without any come back as they always have.
    const { productOptions, ...rest } = ritual as any
    if (productOptions?.length) {
      rest.products = applyRitualOptions(rest.products, productOptions, await getActiveFlashSaleMap())
    }

    return NextResponse.json({ ritual: rest })
  } catch (error) {
    console.error("[rituals/slug] GET error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    await connectDB()
    const { slug } = await params
    const body = await req.json()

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

    const ritual = await Ritual.findOneAndUpdate(
      { slug },
      {
        name: body.name,
        slug: body.slug,
        tagline: body.tagline,
        description: body.description,
        heroImage: body.heroImage,
        color: body.color,
        steps: body.steps,
        idealFor: body.idealFor,
        products: body.products,
        productOptions,
        sortOrder: body.sortOrder,
        isActive: body.isActive,
      },
      { returnDocument: "after" }
    )

    if (!ritual) {
      return NextResponse.json({ error: "Ritual not found" }, { status: 404 })
    }

    return NextResponse.json({ ritual })
  } catch (error) {
    console.error("[rituals/slug] PUT error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    await connectDB()
    const { slug } = await params

    const result = await Ritual.findOneAndDelete({ slug })
    if (!result) {
      return NextResponse.json({ error: "Ritual not found" }, { status: 404 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("[rituals/slug] DELETE error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}


// PATCH /api/rituals/[slug]  -> toggle isActive only (admin list view button)
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    await connectDB()
    const { slug } = await params
    const body = await req.json()

    if (typeof body.isActive !== "boolean") {
      return NextResponse.json({ error: "isActive must be a boolean" }, { status: 400 })
    }

    const ritual = await Ritual.findOneAndUpdate(
      { slug },
      { isActive: body.isActive },
      { returnDocument: "after" }
    )

    if (!ritual) {
      return NextResponse.json({ error: "Ritual not found" }, { status: 404 })
    }

    return NextResponse.json({ ritual })
  } catch (error) {
    console.error("[rituals/slug] PATCH error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}