import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";

import type { ExcerptSummary } from "./contract.ts";

const COUNT_TEXT = {
  zotero: m.excerpt_image_summary_zotero,
  unchecked: m.excerpt_image_summary_unchecked,
  unavailable: m.excerpt_image_summary_unavailable,
  notRefreshed: m.excerpt_image_summary_not_refreshed,
} satisfies Record<keyof ExcerptSummary, (inputs: { count: number }) => string>;

export function reportedCounts(
  summary: ExcerptSummary,
): { kind: keyof ExcerptSummary; count: number }[] {
  return (["zotero", "unchecked", "unavailable", "notRefreshed"] as const)
    .map((kind) => ({ kind, count: summary[kind] ?? 0 }))
    .filter(({ count }) => count > 0);
}

export function excerptSummaryText(summary: ExcerptSummary): string {
  return m.excerpt_image_summary({
    counts: new Intl.ListFormat(runtime.getLocale(), {
      style: "narrow",
    }).format(
      reportedCounts(summary).map(({ kind, count }) =>
        COUNT_TEXT[kind]({ count }),
      ),
    ),
  });
}
