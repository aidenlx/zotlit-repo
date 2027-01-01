import type { OutlineNode } from "#/core/chrome/model.ts";
import type { Chapter } from "#/core/shell/progress.ts";
import type { ShownOutline } from "#/core/state/outline.ts";

import { chapterEntries } from "#/core/shell/progress.ts";

interface Resolved {
  readonly pageIndex: number;
  readonly explicit: readonly unknown[];
}

type Resolve = (dest: string | readonly unknown[]) => Promise<Resolved | null>;

function pointOf(explicit: readonly unknown[]): Chapter["pdfPoint"] {
  const [, fit, ...parts] = explicit as [
    unknown,
    { readonly name?: string } | undefined,
    ...(number | null | undefined)[],
  ];
  const [x, y] = fit?.name === "XYZ" ? parts : [0, parts[0]];
  if (!["XYZ", "FitH", "FitBH"].includes(fit?.name ?? "")) return null;
  return typeof y === "number" ? [x ?? 0, y] : null;
}

async function chapterOf(
  { title, dest }: OutlineNode,
  resolve: Resolve,
): Promise<Chapter | null> {
  const resolved = dest === null ? null : await resolve(dest);
  if (!resolved) return null;
  const { pageIndex, explicit } = resolved;
  return {
    title: title.replaceAll(/\s+/g, " ").trim(),
    pageIndex,
    pdfPoint: pointOf(explicit),
  };
}

async function readChapters(
  outline: ShownOutline,
  resolve: Resolve,
): Promise<readonly Chapter[]> {
  const nodes = "items" in outline ? chapterEntries(outline.items) : [];
  const chapters = await Promise.all(
    nodes.map((node) => chapterOf(node, resolve)),
  );
  return chapters
    .filter((chapter) => chapter !== null)
    .toSorted((a, b) => a.pageIndex - b.pageIndex);
}

export function chaptersReader(
  resolve: Resolve,
): (outline: ShownOutline) => Promise<readonly Chapter[]> {
  let last: {
    readonly outline: ShownOutline;
    readonly chapters: Promise<readonly Chapter[]>;
  } | null = null;
  return (outline) => {
    if (last?.outline !== outline)
      last = { outline, chapters: readChapters(outline, resolve) };
    return last.chapters;
  };
}
