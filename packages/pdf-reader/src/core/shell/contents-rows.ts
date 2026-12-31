import type { FindWords } from "#/core/host.ts";
import type { Section } from "#/core/shell/contents.ts";

export interface ContentsRow {
  readonly index: number;
  /** `null`: it has no entry under it. */
  readonly open: boolean | null;
  /** The parts of the title that the search found. With none, the row leads to a hit. */
  readonly hits: ReturnType<FindWords>;
}

/** A longer outline starts folded. */
const LONG_OUTLINE = 45;
export const foldable = (sections: readonly Section[]): readonly number[] =>
  sections.flatMap(({ node }, index) => (node.items.length > 0 ? [index] : []));

export const foldedAtFirst = (
  sections: readonly Section[],
): ReadonlySet<number> =>
  new Set(sections.length > LONG_OUTLINE ? foldable(sections) : []);

function above(sections: readonly Section[], index: number): number[] {
  const { parent } = sections[index]!;
  return parent === null ? [] : [parent, ...above(sections, parent)];
}

/** Without what hides the entry. */
export function unfoldedTo(
  sections: readonly Section[],
  folded: ReadonlySet<number>,
  index: number,
): ReadonlySet<number> {
  const hides = above(sections, index);
  return new Set([...folded].filter((one) => !hides.includes(one)));
}

export function contentsRows(
  sections: readonly Section[],
  {
    folded,
    words,
    find,
  }: { folded: ReadonlySet<number>; words: string; find: FindWords | null },
): readonly ContentsRow[] {
  if (words === "" || !find)
    return sections.flatMap(({ node }, index) =>
      above(sections, index).some((parent) => folded.has(parent))
        ? []
        : [
            {
              index,
              open: node.items.length > 0 ? !folded.has(index) : null,
              hits: [],
            },
          ],
    );
  const found = new Map<number, ReturnType<FindWords>>();
  const kin = new Set<number>();
  for (const [index, { node }] of sections.entries()) {
    const hits = find(node.title, words);
    if (hits.length === 0) continue;
    found.set(index, hits);
    for (const parent of above(sections, index)) kin.add(parent);
  }
  return sections.flatMap((_, index) => {
    const hits = found.get(index);
    return hits || kin.has(index)
      ? [{ index, open: kin.has(index) ? true : null, hits: hits ?? [] }]
      : [];
  });
}

/** The row that stands for the entry: its own, or the folded one over it. */
export function rowOf(
  sections: readonly Section[],
  rows: readonly ContentsRow[],
  index: number,
): number | null {
  const shown = new Set(rows.map((row) => row.index));
  return (
    [index, ...above(sections, index)].find((one) => shown.has(one)) ?? null
  );
}
