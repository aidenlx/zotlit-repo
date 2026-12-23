import type { CollectionCount } from "#worker/item-query/value-counts.ts";
import { Order } from "effect";

import { searchFold } from "@zotlit/shared/search-fold";

import { fit } from "#worker/item-query/value-counts.ts";

export interface CollectionRow {
  readonly id: string;
  readonly collection: CollectionCount;
  readonly name: string;
  readonly depth: number;
  /** Null for a collection with no subcollection to show. */
  readonly expanded: boolean | null;
}

const NAMES = new Intl.Collator(undefined, { numeric: true });

const idOf = (path: readonly string[]) => JSON.stringify(path);

const nameOf = ({ path }: CollectionCount) => path.at(-1) ?? "";

/** The collections in the order of a tree: each one after its parent, the names in their order. */
export const inTreeOrder = (
  collections: readonly CollectionCount[],
): readonly CollectionCount[] =>
  collections.toSorted(({ path: a }, { path: b }) => {
    const at = a.findIndex((name, index) => name !== b[index]);
    if (at === -1) return a.length - b.length;
    const other = b[at];
    return other === undefined ? 1 : NAMES.compare(a[at] ?? "", other);
  });

/** The collections of `shown`, and each collection of `all` that holds one of them. */
export const withParents = (
  shown: readonly CollectionCount[],
  all: readonly CollectionCount[],
): readonly CollectionCount[] => {
  const kept = new Set(
    shown.flatMap(({ path }) =>
      path.map((_, at) => idOf(path.slice(0, at + 1))),
    ),
  );
  return all.filter(({ path }) => kept.has(idOf(path)));
};

/** The rows of the tree whose parents are all open. `open` null shows the first two levels. */
export function treeRows(
  collections: readonly CollectionCount[],
  open: ReadonlySet<string> | null,
): readonly CollectionRow[] {
  const ordered = inTreeOrder(collections);
  const isOpen = (path: readonly string[]) =>
    open === null ? path.length === 1 : open.has(idOf(path));
  const parents = new Set(ordered.map(({ path }) => idOf(path.slice(0, -1))));
  return ordered
    .filter(({ path }) =>
      path.slice(0, -1).every((_, at) => isOpen(path.slice(0, at + 1))),
    )
    .map((collection) => {
      const { path } = collection;
      const id = idOf(path);
      return {
        id,
        collection,
        name: nameOf(collection),
        depth: path.length - 1,
        expanded: parents.has(id) ? isOpen(path) : null,
      };
    });
}

export function toggled(
  rows: readonly CollectionRow[],
  id: string,
  open: ReadonlySet<string> | null,
): ReadonlySet<string> {
  const now = new Set(
    open ?? rows.flatMap((row) => (row.expanded === true ? [row.id] : [])),
  );
  if (!now.delete(id)) now.add(id);
  return now;
}

/** The collections at any depth that fit the typed text by their name, or else by their path. */
export function collectionHits(
  collections: readonly CollectionCount[],
  typed: string,
): readonly CollectionRow[] {
  const folded = searchFold(typed.trim());
  return collections
    .flatMap((collection) => {
      const byName = fit(searchFold(nameOf(collection)), folded);
      const path = searchFold(collection.path.join("/"));
      const rank = byName > 0 ? byName : path.includes(folded) ? 0.5 : 0;
      return rank > 0 ? [{ collection, rank }] : [];
    })
    .toSorted(
      Order.combineAll([
        Order.mapInput(Order.flip(Order.Number), ({ rank }) => rank),
        Order.mapInput(
          Order.flip(Order.Number),
          ({ collection }) => collection.papers,
        ),
        Order.mapInput(Order.String, ({ collection }) => collection.value),
      ]),
    )
    .map(({ collection }) => ({
      id: idOf(collection.path),
      collection,
      name: nameOf(collection),
      depth: 0,
      expanded: null,
    }));
}
