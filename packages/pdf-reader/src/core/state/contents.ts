import type { SectionPlace, SeenArea } from "#/core/shell/contents.ts";
import type { ShownOutline } from "#/core/state/outline.ts";
import * as Atom from "effect/reactivity/Atom";

import { sectionAt, sectionsOf } from "#/core/shell/contents.ts";

/** What the person did in the contents. It outlives the list, and ends with the document. */
export interface ContentsView {
  /** `null`: as the outline starts. */
  readonly folded: ReadonlySet<number> | null;
  readonly query: string;
  /** The entry that the person went to last. */
  readonly asked: number | null;
}

export const untouchedContents: ContentsView = {
  folded: null,
  query: "",
  asked: null,
};

export function makeContentsAtoms(outline: Atom.Atom<ShownOutline>) {
  const sections = Atom.make((get) => {
    const shown = get(outline);
    return sectionsOf("items" in shown ? shown.items : []);
  });
  /** `null` until the list asks for them. */
  const places = Atom.make<readonly (SectionPlace | null)[] | null>(null);
  const seen = Atom.make<SeenArea | null>(null);
  const view = Atom.make(untouchedContents);
  const current = Atom.make((get) => {
    const [at, area] = [get(places), get(seen)];
    return at && area && sectionAt(at, area, get(view).asked);
  });
  return { sections, places, seen, view, current };
}

export type ContentsAtoms = ReturnType<typeof makeContentsAtoms>;
