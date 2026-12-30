import type { Citation, Block, Inline } from "#worker/citation-engine/ast.ts";

import { regex } from "@zotlit/config/regex";
import type { PandocCitationItem } from "@zotlit/templates/pandoc-citation";
export type CitationGroup = readonly Citation[];
export function citationBlocks(citations: readonly CitationGroup[]) {
  return JSON.stringify(
    citations.map((group): Block => ({
      t: "Para",
      c: [{ t: "Cite", c: [group, []] }],
    })),
  );
}
export function namedCitations(
  group: CitationGroup,
  keys: readonly (string | null)[],
  noteNum?: number,
): CitationGroup {
  return group.flatMap((item, index) => {
    const citationId = keys[index];
    return citationId == null
      ? []
      : [
          {
            ...item,
            citationId,
            citationNoteNum: noteNum ?? item.citationNoteNum,
          },
        ];
  });
}
function words(value: string): Inline[] {
  return value
    .split(regex("( +)"))
    .filter(Boolean)
    .map((c) => (c.startsWith(" ") ? { t: "Space" } : { t: "Str", c }));
}
export function generatedCitation(
  item: PandocCitationItem,
  author = false,
): Citation {
  const loc = item.locator;
  return {
    citationId: item.citationKey!,
    citationHash: 0,
    citationNoteNum: 1,
    citationPrefix: words(item.prefix?.trim() ?? ""),
    citationSuffix: words(
      (loc === null ? "" : `, {${loc.label} ${loc.value}}`) +
        (item.suffix ?? ""),
    ),
    citationMode: {
      t: item.suppressAuthor
        ? "SuppressAuthor"
        : author
          ? "AuthorInText"
          : "NormalCitation",
    },
  };
}
