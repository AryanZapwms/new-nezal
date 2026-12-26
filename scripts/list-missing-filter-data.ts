// scripts/list-missing-filter-data.ts
//
// READ ONLY. Lists the active products the /shop filters can't find because
// the information is missing, and the filter choices that find nothing.
// It only runs find() and prints product names; it changes nothing.
//
// Does not read .env files; set the connection yourself (PowerShell):
//   $env:MONGODB_URI = "<connection string>"
//   npx tsx@4.19.2 scripts/list-missing-filter-data.ts
//
// How to fill in what's missing, all in admin:
//   Skin concern     /admin/concerns, edit a concern, add the product
//   Skin type        /admin/products, edit the product, "Skin Types"
//   Soap collection  /admin/collections, the collection's products, add it
import mongoose from "mongoose"
import { CONCERNS, SKIN_TYPES, SOAP_COLLECTIONS } from "../lib/shop-filter-options"
import { concernSlugs, hasConcernTag, matchesSkinType } from "../lib/shop-filters"

async function main() {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set")
  // No model is loaded, so nothing (not even an index) is created
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false })
  const db = mongoose.connection.db!
  const read = (name: string, filter: object, fields: string[]) =>
    db.collection(name).find(filter, { projection: Object.fromEntries(fields.map((f) => [f, 1])) }).toArray()

  const [products, concerns, collections, categories] = await Promise.all([
    read("products", { isActive: { $ne: false } }, ["name", "skinTypes", "concerns", "collectionSlug", "category"]),
    read("concerns", { isActive: { $ne: false } }, ["slug", "products"]),
    read("collections", {}, ["slug", "subCategory"]),
    read("categories", {}, ["slug", "parent"]),
  ])
  products.sort((a, b) => String(a.name).localeCompare(String(b.name)))

  const concernFinds = (p: any, slug: string) => {
    const slugs = concernSlugs(slug)
    return hasConcernTag(p.concerns, slugs) ||
      concerns.some((c) => slugs.includes(c.slug) && (c.products ?? []).some((id: any) => String(id) === String(p._id)))
  }
  const soapSlugs = new Set(SOAP_COLLECTIONS.map((c) => c.slug))
  const soapCategories = new Set(categories.filter((c) => c.slug === "soaps").map((c) => String(c._id)))
  for (const c of categories) if (c.parent && soapCategories.has(String(c.parent))) soapCategories.add(String(c._id))
  const soapCollections = new Set(collections.filter((c) => c.subCategory === "soaps").map((c) => c.slug))
  const isSoap = (p: any) => soapCategories.has(String(p.category)) || soapCollections.has(p.collectionSlug) || /\bsoap\b/i.test(p.name)

  const list = (title: string, rows: string[]) => {
    console.log(`\n${title}: ${rows.length}`)
    for (const row of rows) console.log(`  - ${row}`)
  }
  console.log(`Active products: ${products.length}`)
  list("No skin concern", products.filter((p) => !CONCERNS.some((c) => concernFinds(p, c.slug))).map((p) => p.name))
  list("No skin type", products.filter((p) => !(p.skinTypes ?? []).some((t: unknown) => String(t ?? "").trim())).map((p) => p.name))
  list(
    "Skin type filled in, but not one the filter knows",
    products
      .filter((p) => (p.skinTypes ?? []).some((t: unknown) => String(t ?? "").trim()) && !SKIN_TYPES.some((t) => matchesSkinType(p.skinTypes, t.slug)))
      .map((p) => `${p.name} (${p.skinTypes.join(", ")})`),
  )
  list(
    "Soaps not in one of the filter's soap collections",
    products.filter((p) => isSoap(p) && !soapSlugs.has(p.collectionSlug)).map((p) => `${p.name} (${p.collectionSlug || "no collection"})`),
  )
  list("Filter choices that find no product", [
    ...CONCERNS.filter((c) => !products.some((p) => concernFinds(p, c.slug))).map((c) => `Skin concern: ${c.label} (${c.slug})`),
    ...SKIN_TYPES.filter((t) => !products.some((p) => matchesSkinType(p.skinTypes, t.slug))).map((t) => `Skin type: ${t.label}`),
    ...SOAP_COLLECTIONS.filter((c) => !products.some((p) => p.collectionSlug === c.slug)).map((c) => `Soap collection: ${c.label} (${c.slug})`),
  ])
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => mongoose.disconnect())
