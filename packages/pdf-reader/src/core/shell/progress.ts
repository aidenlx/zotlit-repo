import type { SurfaceKind } from "#/core/types.ts";

export type PagePart = "foot" | "card" | "bar";

interface PaperPlace {
  readonly kind: SurfaceKind;
  readonly touchScreen: boolean;
  readonly edge: "bar" | "rail" | null;
}

export function pagePart({
  kind,
  touchScreen,
  edge,
}: PaperPlace): PagePart | null {
  if (edge === null) return null;
  if (touchScreen && kind !== "hover") return "foot";
  return edge === "bar" ? "bar" : "card";
}

export const hasSideLine = ({ kind, touchScreen, edge }: PaperPlace): boolean =>
  kind === "view" && edge === "rail" && !touchScreen;

export function progressOf(scroll: {
  readonly top: number;
  readonly shown: number;
  readonly total: number;
}): number {
  const room = scroll.total - scroll.shown;
  if (room <= 0) return 0;
  return Math.max(0, Math.min(1, scroll.top / room));
}

export interface Chapter {
  readonly title: string;
  readonly pageIndex: number;
  readonly pdfPoint: readonly [number, number] | null;
}

interface Entry {
  readonly title: string;
  readonly items: readonly Entry[];
}

export function chapterEntries<
  T extends Entry & { readonly items: readonly T[] },
>(items: readonly T[]): readonly T[] {
  const [paperTitle, second] = items;
  return paperTitle && !second && paperTitle.items.length > 0
    ? chapterEntries(paperTitle.items)
    : items;
}

const CLOSE = 1e-3;

export function chapterAt(
  starts: readonly number[],
  progress: number,
): number | null {
  const at = starts.findLastIndex((start) => start <= progress + CLOSE);
  return at === -1 ? null : at;
}
