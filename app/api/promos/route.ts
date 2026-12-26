// app/api/promos/route.ts
import { connectDB } from "@/lib/db";
import { Promo } from "@/lib/models/promo";
import { NextResponse, type NextRequest } from "next/server";
import { isAdmin } from "@/lib/admin-check";

export async function GET(request: NextRequest) {
  try {
    await connectDB();

    const { searchParams } = new URL(request.url);
    // Inactive promos are only listed for an admin
    const activeOnly = searchParams.get("active") === "true" || !(await isAdmin());

    const query: any = {};
    if (activeOnly) {
      query.isActive = true;
    }

    const promos = await Promo.find(query).sort({ priority: -1, createdAt: -1 });

    return NextResponse.json(promos);
  } catch (error) {
    console.error("Error fetching promos:", error);
    return NextResponse.json(
      { error: "Failed to fetch promos" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    //  SECURITY CHECK: Only admins can create promos
    if (!(await isAdmin())) {
      return NextResponse.json({ error: "Access denied. Admin privileges required." }, { status: 403 });
    }

    await connectDB();

    const body = await request.json();
    const {
      title,
      message,
      link,
      linkText,
      backgroundColor,
      textColor,
      isActive,
      priority,
    } = body;

    const promo = new Promo({
      title,
      message,
      link: link || "",
      linkText: linkText || "",
      backgroundColor: backgroundColor || "#000000",
      textColor: textColor || "#ffffff",
      isActive: isActive ?? true,
      priority: priority || 0,
    });

    await promo.save();

    return NextResponse.json(promo, { status: 201 });
  } catch (error) {
    console.error("Error creating promo:", error);
    return NextResponse.json(
      { error: "Failed to create promo" },
      { status: 500 }
    );
  }
}
