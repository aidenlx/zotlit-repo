import { Effect, Stream } from "effect";

import { held, viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";

import type { SearchTarget } from "./guidance.ts";
import type { SearchState } from "./search-state.ts";
import { IDLE, searchRerunKey } from "./search-state.ts";
import { ItemLookup } from "./service.ts";

export const searchStateAtom = held<SearchState>(
  Stream.unwrap(Effect.map(ItemLookup, (lookup) => lookup.stateChanges)),
  IDLE,
);

export const searchRerunAtom = held<string>(
  Stream.unwrap(
    Effect.map(ItemLookup, (lookup) =>
      Stream.changes(
        Stream.map(lookup.stateChanges, (state) => searchRerunKey(state)),
      ),
    ),
  ),
  searchRerunKey(IDLE),
);

export const openSearchTargetCommand = viewRuntime.fn((target: SearchTarget) =>
  Effect.flatMap(ItemLookup, (lookup) => lookup.open(target)),
);
