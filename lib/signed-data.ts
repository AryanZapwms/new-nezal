// lib/signed-data.ts
//
// Data the server hands to the browser and must get back unchanged, such as a
// delivery rate it has already looked up. Signed, not encrypted: never put
// anything in it that the customer may not see.
import crypto from "crypto"

function signatureOf(purpose: string, body: string): Buffer | null {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) return null
  return crypto.createHmac("sha256", secret).update(`signed-data:${purpose}:${body}`).digest()
}

/** null when no secret is set; callers then work without it. */
export function signData(purpose: string, data: unknown, validForMs: number): string | null {
  const body = Buffer.from(JSON.stringify({ data, until: Date.now() + validForMs })).toString("base64url")
  const signature = signatureOf(purpose, body)
  return signature ? `${body}.${signature.toString("base64url")}` : null
}

/** What was signed for this purpose, or null if it was changed, has expired or isn't ours. */
export function readSignedData<T>(purpose: string, token: unknown): T | null {
  if (typeof token !== "string") return null
  const [body, given, ...rest] = token.split(".")
  if (!body || !given || rest.length) return null
  const expected = signatureOf(purpose, body)
  const signature = Buffer.from(given, "base64url")
  if (!expected || signature.length !== expected.length || !crypto.timingSafeEqual(signature, expected)) return null
  try {
    const { data, until } = JSON.parse(Buffer.from(body, "base64url").toString("utf8"))
    return typeof until === "number" && until > Date.now() ? (data as T) : null
  } catch {
    return null
  }
}
