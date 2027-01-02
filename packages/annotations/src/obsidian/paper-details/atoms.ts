import type { Screen } from "#core/paper-details/model.ts";
import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";

import { held } from "@zotlit/obsidian-kit/view-atoms.ts";

import { PaperDetails } from "./service.ts";

export const screenAtom = Atom.family((attachmentKey: string) =>
  held<Screen>(
    Stream.unwrap(
      Effect.map(PaperDetails, (details) => details.screen(attachmentKey)),
    ),
    { _tag: "Loading" },
  ),
);
