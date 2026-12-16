// lib/models/ritual.ts
import mongoose from "mongoose"

const ritualStepSchema = new mongoose.Schema(
  {
    stepNumber: { type: Number, required: true },     // 1, 2, 3...
    title: { type: String, required: true },           // e.g. "Cleanse"
    description: { type: String, default: "" },        // e.g. "Start with a gentle cleanse to remove impurities"
    // Optional: link this step to a specific product within the ritual
    // (e.g. Step 1 "Cleanse" -> the specific face wash product)
    productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
  },
  { _id: false }
)

const ritualSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },             // "Clear Skin Ritual"
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    tagline: { type: String, default: "" },             // short hook line for cards
    description: { type: String, default: "" },         // longer intro paragraph on the ritual page
    heroImage: { type: String, default: "" },            // card image + page hero
    color: { type: String, default: "#F3F5EF" },          // background tint for hero section

    // Ordered routine steps (Cleanse -> Treat -> Moisturize -> Protect, etc.)
    // Optional — not every ritual needs a step-by-step routine.
    steps: { type: [ritualStepSchema], default: [] },

    // "Ideal For" bullet list — audience/skin-type/occasion targeting
    // e.g. ["Oily skin", "Acne-prone skin", "Teenagers & young professionals"]
    idealFor: { type: [String], default: [] },

    // Curated product list for this ritual (admin-selected, ordered)
    products: [{ type: mongoose.Schema.Types.ObjectId, ref: "Product" }],

    // Optional fixed size per product, chosen by the admin. When a product
    // has an entry here, the ritual page shows ONLY that size (e.g. only
    // "50gm" for Almond Bliss). Products without an entry show all sizes
    // and the customer picks. Matched against product.sizes by size + unit.
    productSizes: {
      type: [
        new mongoose.Schema(
          {
            productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
            size: { type: String, required: true },
            unit: { type: String, required: true },
          },
          { _id: false }
        ),
      ],
      default: [],
    },

    // Optional image per product, chosen by the admin from that product's
    // own images. Products without an entry show their default image.
    productImages: {
      type: [
        new mongoose.Schema(
          {
            productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
            image: { type: String, required: true },
          },
          { _id: false }
        ),
      ],
      default: [],
    },

    sortOrder: { type: Number, default: 0 },             // controls homepage card order
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
)

ritualSchema.index({ isActive: 1, sortOrder: 1 })

// Cleans the admin's productSizes payload: keeps only well-formed entries
// for products that are actually in this ritual, one entry per product.
export function sanitizeProductSizes(input: unknown, productIds: unknown): { productId: string; size: string; unit: string }[] {
  if (!Array.isArray(input)) return []
  const allowed = new Set((Array.isArray(productIds) ? productIds : []).map(String))
  const seen = new Set<string>()
  const out: { productId: string; size: string; unit: string }[] = []
  for (const e of input as any[]) {
    const productId = e?.productId ? String(e.productId) : ""
    if (!productId || !allowed.has(productId) || seen.has(productId)) continue
    if (typeof e.size !== "string" || !e.size || typeof e.unit !== "string" || !e.unit) continue
    seen.add(productId)
    out.push({ productId, size: e.size, unit: e.unit })
  }
  return out
}

// Cleans the admin's productImages payload: one well-formed image URL per
// product, only for products that are actually in this ritual.
export function sanitizeProductImages(input: unknown, productIds: unknown): { productId: string; image: string }[] {
  if (!Array.isArray(input)) return []
  const allowed = new Set((Array.isArray(productIds) ? productIds : []).map(String))
  const seen = new Set<string>()
  const out: { productId: string; image: string }[] = []
  for (const e of input as any[]) {
    const productId = e?.productId ? String(e.productId) : ""
    if (!productId || !allowed.has(productId) || seen.has(productId)) continue
    const image = typeof e.image === "string" ? e.image.trim() : ""
    if (!image || !/^(https?:\/\/|\/)/i.test(image)) continue
    seen.add(productId)
    out.push({ productId, image })
  }
  return out
}

export const Ritual = mongoose.models.Ritual || mongoose.model("Ritual", ritualSchema)