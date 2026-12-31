import type { OutlineNode } from "#/core/chrome/model.ts";

/** An entry of the outline. The entries stand in the order of the outline, so an index names one. */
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

/** What the person sees: the place at the upper edge, and the height in points. */
export interface SeenArea extends SectionPlace {
  readonly top: number;
  readonly height: number;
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

/** A heading this far under the upper edge is the one that the person reads. */
const READ_FROM_TOP_POINTS = 90;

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
      (top <= seen.top + READ_FROM_TOP_POINTS && top >= seen.top - seen.height)
    );
  return pageIndex === seen.pageIndex + 1 && seen.top < seen.height;
}

/**
 * The last entry at the upper edge or before it. `asked` is the entry that the
 * person went to: a short last page cannot bring it to the upper edge.
 */
export function sectionAt(
  places: readonly (SectionPlace | null)[],
  seen: SeenArea,
  asked: number | null = null,
): number | null {
  const wanted = asked === null ? null : places[asked];
  if (wanted && isInSight(wanted, seen)) return asked;
  const at = places.findLastIndex(
    (place) =>
      place !== null &&
      (place.pageIndex < seen.pageIndex ||
        (place.pageIndex === seen.pageIndex &&
          (place.top === null ||
            place.top >= seen.top - READ_FROM_TOP_POINTS))),
  );
  return at < 0 ? null : at;
}
