import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { PaymentSettings } from "@/lib/models/payment-settings";
import { DEFAULT_PAYMENT_SETTINGS } from "@/lib/payment-settings";
import { connectDB } from "@/lib/db";
import { User } from "@/lib/models/user";

export async function GET(request: NextRequest) {
  try {
    // Read-only and not sensitive — the checkout and cart pages need these
    // fee/shipping settings for regular customers, not just admins.
    await connectDB();

    const settings = await PaymentSettings.findOneAndUpdate(
      {},
      { $setOnInsert: DEFAULT_PAYMENT_SETTINGS },
      { returnDocument: "after", upsert: true, setDefaultsOnInsert: true }
    );
    return NextResponse.json(settings);
  } catch (error) {
    console.error("Error fetching payment settings:", error);
    return NextResponse.json({ error: "Failed to fetch payment settings" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const session = await getServerSession();
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await connectDB();
    const user = await User.findOne({ email: session.user.email });
    if (!user || user.role !== "admin") {
      return NextResponse.json({ error: "Access denied. Admin privileges required." }, { status: 403 });
    }

    const {
      enableCOD, enableRazorpay, enableCCAvenue, minCODAmount, maxCODAmount,
      freeShippingEnabled, freeShippingThreshold,
      codFeeEnabled, codFeeType, codFeeValue, codFeeMin,
      useRealTimeCodCharge, // ← new
    } = await request.json();

    const settings = await PaymentSettings.findOneAndUpdate(
      {},
      {
        $set: {
          enableCOD, enableRazorpay, enableCCAvenue, minCODAmount, maxCODAmount,
          freeShippingEnabled, freeShippingThreshold,
          codFeeEnabled, codFeeType, codFeeValue, codFeeMin,
          useRealTimeCodCharge, // ← new
        },
      },
      { returnDocument: "after", upsert: true }
    );

    return NextResponse.json(settings);
  } catch (error) {
    console.error("Error updating payment settings:", error);
    return NextResponse.json({ error: "Failed to update payment settings" }, { status: 500 });
  }
}