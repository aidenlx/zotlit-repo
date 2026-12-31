import type { Citation, Block, Inlines } from "#worker/citation-engine/ast.ts";

export type CitationGroup = readonly Citation[];
export function citationBlock(
  group: CitationGroup,
  fallback: Inlines = [],
): Block {
  return { t: "Para", c: [{ t: "Cite", c: [group, fallback] }] };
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
