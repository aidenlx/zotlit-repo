import type { Chapter } from "#/core/shell/progress.ts";

import type { Hits, Place } from "./hits.ts";
import { hitsBefore } from "./hits.ts";
import type { PageText } from "./page-text.ts";
import { offsetOfTitle, offsetUnder } from "./page-text.ts";

export type HitGroup = {
  readonly id: string;
  readonly pageIndex: number;
  readonly isReferences: boolean;
  readonly first: number;
  readonly count: number;
} & (
  | { readonly kind: "start" | "page" }
  | { readonly kind: "chapter"; readonly title: string }
);

const REFERENCES =
  /^[\d.\s]*(?:references|bibliography|literature cited|works cited|参考文献)/iu;

export function startOf(
  { title, pageIndex, pdfPoint }: Chapter,
  page: PageText | undefined,
): Place {
  const top = pdfPoint?.[1] ?? null;
  const start = page
    ? (offsetOfTitle(page, title, top) ??
      (top === null ? 0 : offsetUnder(page, top)))
    : 0;
  return { pageIndex, start };
}

function byPage(hits: Hits): HitGroup[] {
  return hits.pages.flatMap((page, pageIndex) =>
    page && page.starts.length > 0
      ? [
          {
            kind: "page" as const,
            id: `page-${pageIndex}`,
            pageIndex,
            isReferences: false,
            first: hits.firstHits[pageIndex]!,
            count: page.starts.length,
          },
        ]
      : [],
  );
}

export function groupsOf(
  hits: Hits,
  chapters: readonly Chapter[],
  pageAt: (pageIndex: number) => PageText | undefined,
): readonly HitGroup[] {
  if (chapters.length === 0) return byPage(hits);
  const starts = chapters
    .map((chapter, index) => {
      const place = startOf(chapter, pageAt(chapter.pageIndex));
      return { chapter, index, first: hitsBefore(hits, place) };
    })
    .toSorted((a, b) => a.first - b.first);
  const groups: HitGroup[] = [
    {
      kind: "start" as const,
      id: "start",
      pageIndex: 0,
      isReferences: false,
      first: 0,
      count: starts[0]!.first,
    },
    ...starts.map(({ chapter, index, first }, at) => ({
      kind: "chapter" as const,
      id: `chapter-${index}`,
      title: chapter.title,
      pageIndex: chapter.pageIndex,
      isReferences: REFERENCES.test(chapter.title),
      first,
      count: (starts[at + 1]?.first ?? hits.total) - first,
    })),
  ].filter(({ count }) => count > 0);
  return [
    ...groups.filter(({ isReferences }) => !isReferences),
    ...groups.filter(({ isReferences }) => isReferences),
  ];
}
