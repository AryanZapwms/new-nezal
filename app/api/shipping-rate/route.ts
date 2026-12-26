import { NextRequest, NextResponse } from "next/server";
import mongoose from "mongoose";
import { Product } from "@/lib/models/product";
import { connectDB } from "@/lib/db";
import { isItemQuantity, MAX_ORDER_LINES } from "@/lib/checkout-items";
import { RATE_UNAVAILABLE } from "@/lib/checkout-math";
import {
  DeliveryRateError,
  isPincode,
  lookUpDeliveryRate,
  SHIPPING_BUFFER,
  signDeliveryRate,
  type ParcelLine,
} from "@/lib/delivery-rate";

// The delivery rate the checkout page shows. `token` is that rate, signed, so
// the order can use the same one (lib/delivery-rate.ts).
export async function POST(req: NextRequest) {
  try {
    const { pincode, items } = await req.json();

    if (!isPincode(pincode)) {
      return NextResponse.json({ error: "Valid 6-digit pincode required" }, { status: 400 });
    }
    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ORDER_LINES) {
      return NextResponse.json({ error: "items array required" }, { status: 400 });
    }

    const lines: ParcelLine[] = items.map((i: any) => ({
      productId: String(i?.productId ?? ""),
      size: typeof i?.selectedSize?.size === "string" ? i.selectedSize.size : null,
      quantity: i?.quantity ?? 1,
    }));
    if (lines.some((l) => !mongoose.isObjectIdOrHexString(l.productId) || !isItemQuantity(l.quantity))) {
      return NextResponse.json({ error: "Please check the items in your cart." }, { status: 400 });
    }

    await connectDB();
    const products = await Product.find({ _id: { $in: lines.map((l) => l.productId) } })
      .select("weight length breadth height sizes")
      .lean();
    const byId = new Map((products as any[]).map((p) => [String(p._id), p]));

    const { rate, cheapest, options, weight } = await lookUpDeliveryRate(String(pincode), lines, byId);

    return NextResponse.json({
      serviceable: true,
      rate: cheapest.rate + SHIPPING_BUFFER,
      breakdown: rate.breakdown,
      freightCharge: cheapest.freightCharge,
      codCharge: rate.codCharge,
      courierName: cheapest.courierName,
      etd: cheapest.etd,
      weight,
      options,
      token: signDeliveryRate(String(pincode), lines, rate),
    });
  } catch (err) {
    if (err instanceof DeliveryRateError) {
      return NextResponse.json(
        { serviceable: false, code: err.code, error: err.message },
        // Not a failure: there is no courier for this pincode
        { status: err.code === "NOT_SERVICEABLE" ? 200 : 503 }
      );
    }
    console.error("Shipping rate error:", err instanceof Error ? err.message : err);
    return NextResponse.json({ serviceable: false, code: "DELIVERY_RATE_UNAVAILABLE", error: RATE_UNAVAILABLE }, { status: 500 });
  }
}
