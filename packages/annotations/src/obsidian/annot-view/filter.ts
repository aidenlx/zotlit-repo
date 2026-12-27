import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";

import { markupToPlainText } from "@zotlit/db/annotation-markup";
import { ANNOTATION_COLORS } from "@zotlit/plugin-kernel/annotation-colors.ts";
import type { FoldedText } from "@zotlit/shared/search-fold";
import { searchFold } from "@zotlit/shared/search-fold";

export interface AnnotFilter {
  query: string;
  colors: readonly string[];
  tags: readonly string[];
  editedKey?: string;
}

const SWATCH_PALETTE_ORDER = ANNOTATION_COLORS.map((color) =>
  color.toUpperCase(),
);

function matchesQuery(annot: AnnotationRecord, needle: FoldedText): boolean {
  const has = (text: string | null) =>
    text !== null && searchFold(text).includes(needle);
  return (
    [annot.text, annot.comment].some(
      (markup) => markup !== null && has(markupToPlainText(markup)),
    ) ||
    annot.tags.some(has) ||
    has(annot.pageLabel)
  );
}

function matchesColors(
  annot: AnnotationRecord,
  colors: readonly string[],
): boolean {
  if (colors.length === 0) return true;
  return annot.color !== null && colors.includes(annot.color.toUpperCase());
}

function matchesTags(
  annot: AnnotationRecord,
  tags: readonly string[],
): boolean {
  return annot.tags.some((tag) => tags.includes(tag));
}

export function isFilterActive(filter: AnnotFilter): boolean {
  return (
    filter.query !== "" || filter.colors.length > 0 || filter.tags.length > 0
  );
}

export function filterAnnotations(
  annots: readonly AnnotationRecord[],
  filter: AnnotFilter,
): AnnotationRecord[] {
  const needle = searchFold(filter.query);
  return annots.filter(
    (annot) =>
      annot.key === filter.editedKey ||
      ((needle === "" || matchesQuery(annot, needle)) &&
        matchesColors(annot, filter.colors) &&
        (filter.tags.length === 0 || matchesTags(annot, filter.tags))),
  );
}

function collectColors(annots: readonly AnnotationRecord[]): Set<string> {
  const seen = new Set<string>();
  for (const annot of annots) {
    if (annot.color) seen.add(annot.color.toUpperCase());
  }
  return seen;
}

export function deriveSwatchColors(
  annots: readonly AnnotationRecord[],
): string[] {
  const seen = collectColors(annots);
  const known = SWATCH_PALETTE_ORDER.filter((color) => seen.has(color));
  const unknown = [...seen].filter(
    (color) => !SWATCH_PALETTE_ORDER.includes(color),
  );
  return [...known, ...unknown];
}

export interface SavedFilter {
  colors: string[];
  tags: string[];
}

export function sanitizeSavedFilter(
  raw: unknown,
  annots: readonly AnnotationRecord[],
): SavedFilter | null {
  if (typeof raw !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null) return null;
  const { colors, tags } = parsed as Record<string, unknown>;
  if (!Array.isArray(colors) || !Array.isArray(tags)) return null;
  if (!colors.every((c) => typeof c === "string")) return null;
  if (!tags.every((t) => typeof t === "string")) return null;

  const availableColors = collectColors(annots);
  const availableTags = new Set(annots.flatMap((a) => a.tags));

  const survivingColors = [
    ...new Set(colors.map((c) => c.toUpperCase())),
  ].filter((c) => availableColors.has(c));
  const survivingTags = [...new Set(tags)].filter((tag) =>
    availableTags.has(tag),
  );

  if (survivingColors.length === 0 && survivingTags.length === 0) return null;
  return { colors: survivingColors, tags: survivingTags };
}

export interface TagChip {
  name: string;
  selected: boolean;
  hitCount: number;
  available: boolean;
}

export function deriveTagChips(
  annots: readonly AnnotationRecord[],
  filter: AnnotFilter,
): TagChip[] {
  const availableFilter: AnnotFilter = { ...filter, tags: [] };
  const needle = searchFold(availableFilter.query);
  const seen = new Set<string>();
  const hitCounts = new Map<string, number>();
  for (const annot of annots) {
    const passesColorAndQuery =
      matchesColors(annot, availableFilter.colors) &&
      (needle === "" || matchesQuery(annot, needle));
    for (const tag of annot.tags) {
      seen.add(tag);
      if (passesColorAndQuery) {
        hitCounts.set(tag, (hitCounts.get(tag) ?? 0) + 1);
      }
    }
  }

  const chips = [...seen].map((name) => {
    const hitCount = hitCounts.get(name) ?? 0;
    return {
      name,
      selected: filter.tags.includes(name),
      hitCount,
      available: hitCount > 0,
    };
  });

  return chips.sort((a, b) =>
    b.hitCount - a.hitCount !== 0
      ? b.hitCount - a.hitCount
      : a.name.localeCompare(b.name),
  );
}

export interface CappedSelection<T> {
  shown: T[];
  hiddenCount: number;
}

export function cappedSelection<T>(
  values: readonly T[],
  cap: number,
): CappedSelection<T> {
  return {
    shown: values.slice(0, cap),
    hiddenCount: Math.max(0, values.length - cap),
  };
}
