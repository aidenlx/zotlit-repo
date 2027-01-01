export interface PageNumbers {
  readonly labels: readonly string[] | null;
  readonly pageCount: number;
  readonly from: number;
}

export function pageIndexOf(
  typed: string,
  { labels, pageCount, from }: PageNumbers,
): number | null {
  const text = typed.trim();
  if (text === "") return null;
  const [nearest] = (labels ?? [])
    .flatMap((label, pageIndex) => (label.trim() === text ? [pageIndex] : []))
    .toSorted((a, b) => Math.abs(a - from) - Math.abs(b - from));
  if (nearest !== undefined) return nearest;
  if (!/^\d+$/.test(text)) return null;
  const page = Number(text);
  return page >= 1 && page <= pageCount ? page - 1 : null;
}

export interface PageTexts {
  readonly page: string;
  readonly other: {
    readonly kind: "printed" | "in-file";
    readonly page: string;
  } | null;
}

export function pageTexts(
  pageIndex: number,
  numbers: {
    readonly labels: readonly string[] | null;
    readonly showPageLabels: boolean;
  },
): PageTexts {
  const { labels, showPageLabels } = numbers;
  const place = String(pageIndex + 1);
  const printed = labels?.[pageIndex]?.trim() || null;
  if (printed === null || printed === place)
    return { page: place, other: null };
  return showPageLabels
    ? { page: printed, other: { kind: "in-file", page: place } }
    : { page: place, other: { kind: "printed", page: printed } };
}

export const pageOfAll = (
  { page, other }: PageTexts,
  pageCount: number,
): string =>
  other?.kind === "in-file"
    ? `${page} (${other.page} / ${pageCount})`
    : `${page} / ${pageCount}`;
