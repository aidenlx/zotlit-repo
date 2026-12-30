import type { Pos } from "obsidian";

export type CitationSyntax = "citekey" | "wikilink" | "annotation";

export interface CitationOccurrence {
  kind: CitationSyntax;
  raw: string;
  fragment?: string;
  position: Pos;
  pageLabel?: string | null;
}

export interface MalformedWikilinkCitation {
  occurrence: CitationOccurrence;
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
