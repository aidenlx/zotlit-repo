import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";

import { held } from "@zotlit/obsidian-kit/view-atoms.ts";

import { CitationText } from "./service.ts";

export const citationTextRevisionAtom = Atom.family((path: string) =>
  held(
    Stream.unwrap(
      Effect.map(CitationText, (text) =>
        text.events.pipe(
          Stream.filter(
            (event) => event.type === "invalidated" || event.path === path,
          ),
          Stream.scan(
            () => 0,
            (revision) => revision + 1,
          ),
        ),
      ),
    ),
    0,
  ),
);
