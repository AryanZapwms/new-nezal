// lib/shop-filter-options.ts
//
// The choices in the /shop filters. Which products each one finds is decided
// in lib/shop-filters.ts; scripts/list-missing-filter-data.ts reports the
// products that none of them can find.

export const CONCERNS = [
  { slug: "acne",           label: "Acne" },
  { slug: "dandruff",       label: "Dandruff" },
  { slug: "hairfall",       label: "Hairfall" },
  { slug: "dryness",        label: "Dryness" },
  { slug: "pigmentation",   label: "Pigmentation" },
  { slug: "dullness",       label: "Dullness" },
  { slug: "oily-skin",      label: "Oily Skin" },
  { slug: "sensitive-skin", label: "Sensitive Skin" },
  { slug: "open-pores",     label: "Open Pores" },
  { slug: "stress-relief",  label: "Stress Relief" },
  { slug: "hydration",      label: "Hydration" },
  { slug: "thinning-hair",  label: "Thinning Hair" },
];

export const SKIN_TYPES = [
  { slug: "dry",         label: "Dry" },
  { slug: "oily",        label: "Oily" },
  { slug: "combination", label: "Combination" },
  { slug: "sensitive",   label: "Sensitive" },
  { slug: "normal",      label: "Normal" },
  { slug: "all",         label: "All Types" },
];

export const SOAP_COLLECTIONS = [
  { slug: "rock-soap",      label: "Rock Soap" },
  { slug: "designer-soap",  label: "Designer Soap" },
  { slug: "premium-soap",   label: "Premium Soap" },
  { slug: "aissis-soap",    label: "Aissis Soap" },
  { slug: "chip-soap",      label: "Chip Soap" },
  { slug: "round-soap",     label: "Round Soap" },
  { slug: "doobie-soap",    label: "Doobie Soap" },
];
