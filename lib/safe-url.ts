// lib/safe-url.ts
//
// Checks for addresses typed into admin forms. Only two kinds are allowed:
// a path on this site ("/shop/nezal") or a full https:// address. Everything
// else (http, javascript:, data:, //other-site) is refused.

const MAX_URL_LENGTH = 1000
// Spaces, control characters and backslashes: browsers drop or rewrite them,
// which can turn a harmless-looking path into another site's address
const UNSAFE_CHARS = /[\s\u0000-\u001f\u007f\\]/

/** True for "/path" on this site or a full https:// address. */
export function isSiteOrHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > MAX_URL_LENGTH) return false
  if (UNSAFE_CHARS.test(value)) return false
  if (value.startsWith("/")) return !value.startsWith("//")
  if (!/^https:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    return url.protocol === "https:" && !!url.hostname && !url.username && !url.password
  } catch {
    return false
  }
}
