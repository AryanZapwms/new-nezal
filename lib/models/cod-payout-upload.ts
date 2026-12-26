// lib/models/cod-payout-upload.ts
//
// One COD payout file that an admin confirmed: which orders it marked as
// received, so the whole upload can be undone. The file itself is not kept.
// See lib/cod-payout.ts.
import mongoose from "mongoose"

const codPayoutUploadSchema = new mongoose.Schema(
  {
    by: { type: String, required: true }, // admin's email
    fileHash: { type: String, required: true },
    crfIds: [String],
    count: { type: Number, required: true },
    amount: { type: Number, required: true },
    // The orders, each as it was when it was marked, so undo can tell if it changed since
    orders: [
      {
        _id: false,
        order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
        amount: Number,
        totalAmount: Number,
        orderStatus: String,
        shippingStatus: String,
        paymentStatus: String,
      },
    ],
    undoneAt: { type: Date },
    undoneBy: { type: String },
    undoneCount: { type: Number },
  },
  { timestamps: true }
)

export const CodPayoutUpload: mongoose.Model<any> =
  mongoose.models.CodPayoutUpload || mongoose.model("CodPayoutUpload", codPayoutUploadSchema)
