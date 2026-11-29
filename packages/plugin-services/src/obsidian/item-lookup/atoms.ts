import { Effect, Stream } from "effect";

import { held } from "@zotlit/obsidian-kit/view-atoms.ts";

import type { IndexNotice } from "./service.ts";
import { ItemLookup } from "./service.ts";

export const searchIndexAtom = held<IndexNotice | null>(
  Stream.unwrap(Effect.map(ItemLookup, (lookup) => lookup.indexChanges)),
  null,
);
