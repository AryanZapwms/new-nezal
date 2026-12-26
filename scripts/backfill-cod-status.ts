// scripts/backfill-cod-status.ts
//
// Sets the COD status of orders from before that field existed. DRY RUN unless
// --apply is given: it only prints what it would do. Prints order numbers and
// amounts, no customer details. Rules: lib/cod-backfill.ts. Safe to run again.
//
// Does not read .env files; set the connection yourself (PowerShell):
//   $env:MONGODB_URI = "<connection string>"
//   npx tsx@4.19.2 scripts/backfill-cod-status.ts            (dry run)
//   npx tsx@4.19.2 scripts/backfill-cod-status.ts --apply    (saves)
import mongoose from "mongoose"
import { backfillCodStatus } from "../lib/cod-backfill"
import { COD_LABELS } from "../lib/cod-status"

async function main() {
  const args = process.argv.slice(2)
  const unknown = args.filter((arg) => arg !== "--apply")
  if (unknown.length) throw new Error(`Unknown option: ${unknown.join(" ")}`)
  const apply = args.includes("--apply")
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set")

  // No model is loaded, so nothing else (not even an index) is created
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false })
  const { plan, saved } = await backfillCodStatus(mongoose.connection.db!.collection("orders"), { apply })

  console.log(apply ? "SAVING" : "DRY RUN: nothing is changed")
  console.log(`COD orders without a status: ${plan.length}`)
  const show = (title: string, rows: typeof plan) => {
    const total = rows.reduce((sum, row) => sum + (row.order.totalAmount ?? 0), 0)
    console.log(`\n${title}: ${rows.length} orders, Rs ${total.toFixed(2)}`)
    for (const row of rows) console.log(`  ${row.order.orderNumber}  Rs ${(row.order.totalAmount ?? 0).toFixed(2)}${"why" in row ? `  ${row.why}` : ""}`)
  }
  for (const status of ["to_collect", "collected", "returned"] as const) show(COD_LABELS[status], plan.filter((p) => p.status === status))
  show("Left as Not set, check by hand", plan.filter((p) => !p.status))
  console.log(apply ? `\nSaved: ${saved}` : "\nNothing was changed. Add --apply to save.")
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(() => mongoose.disconnect())
