// lib/models/product.ts
import mongoose from "mongoose"
import { CUSTOM_TAG_MAX_LENGTH, PRESET_TAG_IDS } from "../product-tags"
import { BANNER_ALT_MAX } from "../product-banner"
import { PACK_LABEL_MAX, PACK_MAX, PACK_MIN, PACK_OFFER_MAX, PACK_PERCENT_MAX } from "../product-packs"

// Optional banner on the product page. No defaults: a product without one has
// no `banner` field. Rules: lib/product-banner.ts.
const bannerSchema = new mongoose.Schema(
  {
    enabled: Boolean,
    image: { type: String, trim: true },
    mobileImage: { type: String, trim: true },
    alt: { type: String, trim: true, maxlength: BANNER_ALT_MAX },
    link: { type: String, trim: true },
  },
  { _id: false }
)

const productSchema = new mongoose.Schema(
  {
    numericId: { type: Number, unique: true, sparse: true, index: true },
    name: {
      type: String,
      required: true,
    },
    slug: {
      type: String,
      required: true,
      lowercase: true,
    },

    description: String,
    price: {
      type: Number,
      required: true,
    },
    discountPrice: Number,
    image: String,
    images: [String],
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      required: false,
    },
    company: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Company",
      required: true,
    },
    stock: {
      type: Number,
      default: 0,
    },
    
   sku: {
  type: String,
  required: true,
  trim: true,
},
weight: {
  type: Number,
  default: 0.3, // kg — used for Shiprocket shipment weight calculation
},
length: {
  type: Number,
  default: 10, // cm
},
breadth: {
  type: Number,
  default: 10, // cm
},
height: {
  type: Number,
  default: 10, // cm
},
hsn: {
  type: String,
  default: "",
  trim: true,
},

// ─── Amazon marketplace link ───────────────────────────────────────────
// Raw Amazon product URL, entered in the admin panel. Optional — the
// "Buy on Amazon" button only renders on the product page when this is set.
amazonUrl: {
  type: String,
  default: "",
  trim: true,
},

// ─── GST ────────────────────────────────────────────────────────────────
// Percentage. Prices (`price`, `sizes[].price`) are GST-inclusive — this
// field is used only to compute the tax breakdown shown in cart/checkout.
gstPercent: {
  type: Number,
  default: null,
  min: 0,
  max: 28,
},

    // ─── Legacy fields (kept for backward compatibility) ───────────────────
    ingredients: [String],
    benefits: [String],
    usage: String,
    suitableFor: [String],

    // ─── Collection architecture fields ────────────────────────────────────

    // Slug of the parent collection — e.g. "face-serum", "rock-soap"
    collectionSlug: {
      type: String,
      lowercase: true,
      trim: true,
      index: true,
    },

    // Specific variant name within the collection
    // e.g. "Tea Tree + Salicylic Acid", "Lavender", "Papaya Whitening"
    variantLabel: {
      type: String,
      trim: true,
    },

    // Skin types this product is suited for
    // Extends legacy suitableFor with a consistent slug-style array
    skinTypes: {
      type: [String], // e.g. ["oily", "acne-prone", "combination"]
      default: [],
    },

    // Concern slugs this product addresses
    // Used to power /concerns/[slug] pages
    concerns: {
      type: [String], // e.g. ["acne", "open-pores", "pigmentation"]
      default: [],
      index: true,
    },

      // ─── Structured product detail sections ────────────────────────────────
    whyYoullLoveIt: {
      type: [String],
      default: [],
    },
 
    fragranceExp: {
      type: [String], // e.g. ["Cool", "Fresh", "Revitalizing"]
      default: [],
    },
 
    whoIsItFor: {
      type: String,
      default: "",
    },
 
    skinHairConcern: {
      type: String,
      default: "",
    },
 
    expectedResults: {
      type: String,
      default: "",
    },


    // Structured ingredients with per-ingredient benefit copy
    // Richer than flat ingredients[] — used on collection pages
    keyIngredients: [
      {
        name: { type: String, required: true },   // e.g. "Tea Tree Oil"
        benefit: { type: String, required: true }, // e.g. "Controls excess sebum naturally"
        icon: String,                              // optional image/icon URL
      },
    ],

    // Where this product sits in a skincare/haircare routine
    ritualStep: {
      type: String,
      enum: ["cleanse", "exfoliate", "treat", "moisturize", "protect", "style", "other"],
      default: "other",
    },

    // ─── Results / before-after ─────────────────────────────────────────────
    results: [
      {
        image: String,
        title: String,
        text: String,
      },
    ],

    // ─── Size variants ──────────────────────────────────────────────────────
    sizes: [
  {
    size: String,
    unit: { type: String, enum: ["ml", "l", "g", "kg"], default: "ml" },
    quantity: Number,
    price: Number,
    discountPrice: Number,
    stock: { type: Number, default: 0 },
    sku: String,
    // ── new: this variant's actual packed shipping data ──
    weight: Number,    // kg, weight of the full pack as shipped
    length: Number,    // cm
    breadth: Number,   // cm
    height: Number,    // cm
    // ── Packs and hiding — see lib/product-packs.ts ──
    // Hidden sizes can't be bought and stay in the Shiprocket catalogue with
    // stock 0. Saved sizes are never deleted or moved (Shiprocket ids depend
    // on the position), only hidden. No defaults: absent = visible single.
    hidden: Boolean,
    // Set only on packs: how many base units, and the base size's position
    packOf: { type: Number, min: PACK_MIN, max: PACK_MAX },
    packBaseIndex: { type: Number, min: 0 },
    packPricing: { type: String, enum: ["percent", "price"] },
    packPercentOff: { type: Number, min: 0, max: PACK_PERCENT_MAX },
    packLabel: { type: String, trim: true, maxlength: PACK_LABEL_MAX },
    packOffer: { type: String, trim: true, maxlength: PACK_OFFER_MAX },
  },
],

    isActive: {
      type: Boolean,
      default: true,
    },
    sortOrder: {
  type: Number,
  default: 0,
  index: true,
},

    // ─── Ratings ─────────────────────────────────────────────────────────
    // Average star rating (0-5) and how many reviews it's based on. Shown
    // as a star row on product cards — see components/product-card.tsx.
    // Populated externally (e.g. synced from a reviews platform or
    // computed from a reviews collection); this schema just stores the
    // resulting snapshot so it survives normal .save() calls.
    rating: {
      type: Number,
      default: null,
      min: 0,
      max: 5,
    },
    reviewCount: {
      type: Number,
      default: 0,
      min: 0,
    },

    // Admin-set flag — shows a "Best Seller" ribbon on cards and the product
    // detail page. Independent of HeroProduct.isBestSeller (which only
    // controls the homepage Hero Products carousel badge).
    isBestSeller: {
      type: Boolean,
      default: false,
    },

    // Product tag — the label in the top-right corner of the image. No
    // defaults: a product without productTag is "Automatic" (Bestseller when
    // isBestSeller is ticked). Rules and labels: lib/product-tags.ts.
    productTag: {
      type: String,
      enum: ["none", "custom", ...PRESET_TAG_IDS],
    },
    productTagText: {
      type: String,
      trim: true,
      maxlength: CUSTOM_TAG_MAX_LENGTH,
    },
    productTagStyle: {
      type: String,
      enum: [...PRESET_TAG_IDS],
    },

    banner: { type: bannerSchema, default: undefined },

    // ─── Sale mechanisms ─────────────────────────────────────────────────
    // Three sale sources exist: direct (this product), collection (parent
    // collection's sale), and flash (lib/models/flashsale.ts — time-boxed,
    // checked live and always wins while active; never persisted here).
    //
    // Direct and collection sale are each recorded independently below so
    // that clearing one can fall back to the other. `saleSource`/
    // `salePercentage`/`saleSourceId`/`saleAppliedAt` are the denormalized
    // "whichever of direct/collection is most recently set" snapshot used
    // for display and `discountPrice` — see lib/sale.ts, the single place
    // that writes these. Never set them by hand elsewhere.

    directSalePercentage: { type: Number, default: null, min: 0, max: 100 },
    directSaleAppliedAt: { type: Date, default: null },

    collectionSalePercentage: { type: Number, default: null, min: 0, max: 100 },
    collectionSaleAppliedAt: { type: Date, default: null },
    collectionSaleId: { type: mongoose.Schema.Types.ObjectId, ref: "Collection", default: null },

    saleSource: {
      type: String,
      enum: ["none", "direct", "collection"],
      default: "none",
    },
    salePercentage: { type: Number, default: null, min: 0, max: 100 },
    saleSourceId: { type: mongoose.Schema.Types.ObjectId, default: null },
    saleAppliedAt: { type: Date, default: null },

  },
  {
    timestamps: true,
    indexes: [
      { isActive: 1, company: 1, category: 1 },
      { createdAt: -1 },
      { slug: 1 },
      { company: 1 },
      { category: 1 },
      { isActive: 1, createdAt: -1 },
      // New indexes for collection architecture
      { collectionSlug: 1 },
      { concerns: 1 },
      { isActive: 1, collectionSlug: 1 },
      { collectionSaleId: 1 },
    ],
  },

)

// Listing queries (lib/product-listing.ts): brand and category pages with the
// default "featured"/manual sort (sortOrder, then newest).
productSchema.index({ isActive: 1, company: 1, sortOrder: 1, createdAt: -1 })
productSchema.index({ isActive: 1, category: 1, sortOrder: 1, createdAt: -1 })

export const Product =
  mongoose.models.Product || mongoose.model("Product", productSchema)