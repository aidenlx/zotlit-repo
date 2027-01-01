import type { Pos } from "obsidian";

export type CitationSyntax = "citekey" | "wikilink" | "annotation";

export interface CitationOccurrence {
  footnoteRef?: number;
  kind: CitationSyntax;
  raw: string;
  fragment?: string;
  position: Pos;
  pageLabel?: string | null;
}

export interface MalformedWikilinkCitation {
  occurrence: CitationOccurrence;
}

export function compareCitationOrder(
  a: CitationOccurrence,
  b: CitationOccurrence,
) {
  const left = a.position.start.offset;
  const right = b.position.start.offset;
  const order = (a.footnoteRef ?? left) - (b.footnoteRef ?? right);
  return order === 0 ? left - right : order;
}

export function occurrencesEqual(
  prev: readonly CitationOccurrence[],
  next: readonly CitationOccurrence[],
): boolean {
  if (prev.length !== next.length) return false;
  return prev.every((occurrence, index) => {
    const other = next[index]!;
    return (
      occurrence.kind === other.kind &&
      occurrence.raw === other.raw &&
      occurrence.fragment === other.fragment &&
      occurrence.pageLabel === other.pageLabel &&
      occurrence.position.start.offset === other.position.start.offset &&
      occurrence.position.end.offset === other.position.end.offset
    );
  });
}
