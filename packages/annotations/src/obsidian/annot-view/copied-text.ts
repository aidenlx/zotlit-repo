import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";

import { markupToPlainText } from "@zotlit/db/annotation-markup";

export function copiedText(
  cards: readonly Pick<AnnotationRecord, "text" | "comment">[],
): string {
  return cards
    .map(({ text, comment }) => markupToPlainText(text || comment || ""))
    .filter(Boolean)
    .join("\n\n");
}
