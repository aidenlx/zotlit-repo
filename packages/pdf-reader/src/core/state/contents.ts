import type { SectionPlace, SeenArea } from "#/core/shell/contents.ts";
import type { ShownOutline } from "#/core/state/outline.ts";
import * as Atom from "effect/reactivity/Atom";

import { sectionAt, sectionsOf } from "#/core/shell/contents.ts";

/** Outlives the list, and ends with the document. */
export interface ContentsView {
  readonly folded: ReadonlySet<number> | null;
  readonly query: string;
  readonly wentTo: number | null;
}

export const untouchedContents: ContentsView = {
  folded: null,
  query: "",
  wentTo: null,
};

export function makeContentsAtoms(outline: Atom.Atom<ShownOutline>) {
  const sections = Atom.make((get) => {
    const shown = get(outline);
    return sectionsOf("items" in shown ? shown.items : []);
  });
  const places = Atom.make<readonly (SectionPlace | null)[] | null>(null);
  const seen = Atom.make<SeenArea | null>(null);
  const view = Atom.make(untouchedContents);
  const current = Atom.make((get) => {
    const [at, area] = [get(places), get(seen)];
    return at && area && sectionAt(at, area, get(view).wentTo);
  });
  return { sections, places, seen, view, current };
}

export type ContentsAtoms = ReturnType<typeof makeContentsAtoms>;
