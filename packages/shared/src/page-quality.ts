import type { PageQualityStatus } from "./anchor.ts";

/** On 30 PDFs, each page of the one with a font of no Unicode has 0.70% to 2.0% such characters, and each other page 0.35% or less, all of them signs of formulas. */
const BROKEN_SHARE = 0.005;

/** Null: the page could not be read. */
export function pageQuality(
  counts: { readonly chars: number; readonly noUnicode: number } | null,
): PageQualityStatus {
  if (counts === null) return "failed";
  if (counts.chars === 0) return "scanned-no-text";
  return counts.noUnicode / counts.chars >= BROKEN_SHARE
    ? "broken-cmap"
    : "read";
}
