import type { OutlineNode } from "#/core/chrome/model.ts";

export interface Section {
  readonly node: OutlineNode;
  readonly level: number;
  readonly parent: number | null;
}

/** `top` is in points from the lower edge of the page. `null`: the top of the page. */
export interface SectionPlace {
  readonly pageIndex: number;
  readonly top: number | null;
}

export interface SeenArea extends SectionPlace {
  readonly top: number;
  readonly height: number;
  /** `null`: this is the last page. */
  readonly nextPageHeight: number | null;
}

export const placeOf = (
  pageIndex: number,
  explicit: readonly unknown[],
): SectionPlace => {
  const [, kind, ...numbers] = explicit as readonly [
    unknown,
    { readonly name?: string } | null | undefined,
    ...unknown[],
  ];
  const at = { XYZ: 1, FitH: 0, FitBH: 0, FitR: 3 }[kind?.name ?? ""];
  const top = at === undefined ? null : numbers[at];
  return { pageIndex, top: typeof top === "number" ? top : null };
};

const HEADING_BELOW_TOP_POINTS = 90;

export function sectionsOf(nodes: readonly OutlineNode[]): readonly Section[] {
  const sections: Section[] = [];
  const add = (
    items: readonly OutlineNode[],
    level: number,
    parent: number | null,
  ) => {
    for (const node of items) {
      const index = sections.push({ node, level, parent }) - 1;
      add(node.items, level + 1, index);
    }
  };
  add(nodes, 0, null);
  return sections;
}

function isInSight({ pageIndex, top }: SectionPlace, seen: SeenArea): boolean {
  if (pageIndex === seen.pageIndex)
    return (
      top === null ||
      (top <= seen.top + HEADING_BELOW_TOP_POINTS &&
        top >= seen.top - seen.height)
    );
  return pageIndex === seen.pageIndex + 1 && seen.top < seen.height;
}

function isReached(
  { pageIndex, top }: SectionPlace,
  { nextPageHeight, ...seen }: SeenArea,
): boolean {
  if (pageIndex < seen.pageIndex) return true;
  const edge = seen.top - HEADING_BELOW_TOP_POINTS;
  if (pageIndex === seen.pageIndex) return top === null || top >= edge;
  if (pageIndex > seen.pageIndex + 1 || nextPageHeight === null) return false;
  return (top ?? nextPageHeight) >= edge + nextPageHeight;
}

/** A short last page cannot scroll `wentTo` to the upper edge. */
export function sectionAt(
  places: readonly (SectionPlace | null)[],
  seen: SeenArea,
  wentTo: number | null = null,
): number | null {
  const wanted = wentTo === null ? null : places[wentTo];
  if (wanted && isInSight(wanted, seen)) return wentTo;
  const at = places.findLastIndex(
    (place) => place !== null && isReached(place, seen),
  );
  return at < 0 ? null : at;
}
