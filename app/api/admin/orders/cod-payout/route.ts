// app/api/admin/orders/cod-payout/route.ts
//
// Admin only: marks COD orders as received from Shiprocket's payout file.
//   GET   the latest uploads
//   POST  form data: file, and action
//     "preview"  sorts the rows into groups and saves nothing
//     "save"     also takes choices, [{ id, note? }], and the fileHash from the preview
// The file is read in memory and not kept.
import { NextRequest, NextResponse } from "next/server"
import { getAdminUser } from "@/lib/admin-check"
import { PayoutFileError, readPayoutFile } from "@/lib/cod-payout-file"
import { previewPayout, recentPayoutUploads, savePayout, type PayoutChoices } from "@/lib/cod-payout"
import { MAX_PAYOUT_FILE_BYTES, MAX_PAYOUT_NOTE, MAX_PAYOUT_ROWS } from "@/lib/cod-payout-groups"

/** The file, and up to 5,000 order ids with a few notes */
const MAX_BODY_BYTES = MAX_PAYOUT_FILE_BYTES + 1024 * 1024
const TOO_LARGE = `The file can be at most ${MAX_PAYOUT_FILE_BYTES / 1024 / 1024} MB`

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })

export async function GET() {
  if (!(await getAdminUser())) return fail("Unauthorized", 401)
  try {
    return NextResponse.json({ uploads: await recentPayoutUploads() })
  } catch (error) {
    console.error("Loading COD payout uploads failed:", error)
    return fail("Failed to load the earlier uploads", 500)
  }
}

export async function POST(req: NextRequest) {
  const admin = await getAdminUser()
  if (!admin) return fail("Unauthorized", 401)

  const body = await readBody(req)
  if (!body) return fail(TOO_LARGE, 413)
  const form = await new Response(body, { headers: { "Content-Type": req.headers.get("content-type") ?? "" } }).formData().catch(() => null)
  const upload = form?.get("file")
  if (!form || !(upload instanceof Blob) || !upload.size) return fail("Choose a file")
  if (upload.size > MAX_PAYOUT_FILE_BYTES) return fail(TOO_LARGE, 413)
  const action = form.get("action")
  if (action !== "preview" && action !== "save") return fail("Invalid action")

  try {
    const file = readPayoutFile(Buffer.from(await upload.arrayBuffer()))
    if (action === "preview") return NextResponse.json(await previewPayout(file))

    const choices = readChoices(form.get("choices"))
    if (typeof choices === "string") return fail(choices)
    if (form.get("fileHash") !== file.fileHash) return fail("The file changed since the preview. Upload it again.", 409)
    return NextResponse.json(await savePayout({ file, choices, admin: admin.email }))
  } catch (error) {
    if (error instanceof PayoutFileError) return fail(error.message)
    console.error("COD payout upload failed:", error)
    return fail(
      action === "save"
        ? "Something went wrong while saving. Upload the file again to see which orders were marked."
        : "Something went wrong while reading the file",
      500
    )
  }
}

/** The request body, or null as soon as it is over the limit */
async function readBody(req: NextRequest): Promise<Buffer<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = req.body?.getReader()
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/** The orders to save, or what is wrong with them */
function readChoices(value: unknown): PayoutChoices | string {
  let list: unknown
  try {
    list = JSON.parse(typeof value === "string" ? value : "")
  } catch {
    return "Invalid selection"
  }
  if (!Array.isArray(list) || !list.length) return "Choose at least one order"
  if (list.length > MAX_PAYOUT_ROWS) return "Invalid selection"
  const choices: PayoutChoices = new Map()
  for (const item of list) {
    if (typeof item?.id !== "string" || !/^[0-9a-f]{24}$/.test(item.id)) return "Invalid order id"
    if (item.note != null && typeof item.note !== "string") return "Invalid note"
    const note = (item.note ?? "").trim()
    if (note.length > MAX_PAYOUT_NOTE) return `A note can have at most ${MAX_PAYOUT_NOTE} characters`
    choices.set(item.id, note || null)
  }
  return choices
}
