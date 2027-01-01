import { Effect, Stream } from "effect";

import { held } from "@zotlit/obsidian-kit/view-atoms.ts";

import { BibliographyRender } from "./render-cache.ts";

export const bibliographyRevisionAtom = held(
  Stream.unwrap(
    Effect.map(BibliographyRender, (renders) =>
      Stream.scan(
        renders.invalidated,
        () => 0,
        (revision) => revision + 1,
      ),
    ),
  ),
  0,
);
