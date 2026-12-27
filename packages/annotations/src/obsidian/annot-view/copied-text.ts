import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";

import { markupToPlainText } from "@zotlit/db/annotation-markup";

export function copiedText(
  cards: readonly Pick<AnnotationRecord, "text" | "comment" | "tags">[],
): string {
  return cards
    .map(({ text, comment, tags }) =>
      text || comment
        ? markupToPlainText(text || comment || "")
        : tags.join(", "),
    )
    .filter(Boolean)
    .join("\n\n");
}
