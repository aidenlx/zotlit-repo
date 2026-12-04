import { Redacted } from "effect";

export function textIn(value: unknown, seen = new Set<object>()): string {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  if (value instanceof ArrayBuffer)
    return new TextDecoder().decode(new Uint8Array(value));
  if (Redacted.isRedacted(value)) return textIn(Redacted.value(value), seen);
  if (typeof value === "function") return "";
  if (typeof value !== "object" || value === null) return String(value);
  if (seen.has(value)) return "";
  seen.add(value);
  const parts: string[] = [];
  for (
    let holder: object | null = value;
    holder !== null && holder !== Object.prototype;
    holder = Object.getPrototypeOf(holder) as object | null
  )
    for (const key of Reflect.ownKeys(holder)) {
      parts.push(String(key));
      try {
        parts.push(textIn(Reflect.get(holder, key, value), seen));
      } catch {
        parts.push("");
      }
    }
  return parts.join("\n");
}
