import type { Section, SectionPlace, SeenArea } from "#/core/shell/contents.ts";
import type { ShownOutline } from "#/core/state/outline.ts";
import * as Atom from "effect/reactivity/Atom";

import { sectionAt, sectionsOf } from "#/core/shell/contents.ts";

/** Each index here is a place in `sections`, and means nothing in another outline. */
export interface ShownContents {
  readonly sections: readonly Section[];
  readonly places: readonly (SectionPlace | null)[] | null;
  readonly folded: ReadonlySet<number> | null;
  readonly wentTo: number | null;
}

export function makeContentsAtoms(outline: Atom.Atom<ShownOutline>) {
  const shown = Atom.writable(
    (get): ShownContents => {
      const from = get(outline);
      return {
        sections: sectionsOf("items" in from ? from.items : []),
        places: null,
        folded: null,
        wentTo: null,
      };
    },
    (ctx, next: ShownContents) => {
      if (next.sections === ctx.get(shown).sections) ctx.setSelf(next);
    },
  );
  const query = Atom.make("");
  const seen = Atom.make<SeenArea | null>(null);
  const current = Atom.make((get) => {
    const [{ places, wentTo }, area] = [get(shown), get(seen)];
    return places && area && sectionAt(places, area, wentTo);
  });
  return { shown, query, seen, current };
}

export type ContentsAtoms = ReturnType<typeof makeContentsAtoms>;
