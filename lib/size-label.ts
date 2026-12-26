// lib/size-label.ts
//
// The size text customers see, e.g. "100g" or "Pack of 3 (30ml)".
// A saved size name usually already carries its unit ("100g", "50gm",
// "3-pack (300g)", "Pack of 3 (30ml)"), so the unit is added only when the
// name is a bare number ("250" + "ml" -> "250ml"). That avoids text such as
// "Pack of 3 (30ml)ml" and "50gmg". Display only: nothing saved changes.
//
// Free of server-only imports: used by client and server components.

export function sizeLabel(size: { size?: string | null; unit?: string | null } | null | undefined): string {
  const name = typeof size?.size === "string" ? size.size.trim() : ""
  if (!name) return ""
  const unit = typeof size?.unit === "string" ? size.unit.trim() : ""
  return unit && /^\d+(\.\d+)?$/.test(name) ? `${name}${unit}` : name
}
