/** Reads a Zotero timestamp, which is UTC text such as `2026-01-31 08:15:00`. */
export function readTimestamp(text: string): Temporal.Instant {
  return Temporal.Instant.from(`${text.replace(" ", "T")}Z`);
}
