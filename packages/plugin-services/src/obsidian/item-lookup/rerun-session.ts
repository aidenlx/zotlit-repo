import type { Scope } from "effect";
import { Effect, Stream } from "effect";

import type { SearchState } from "./search-state.ts";
import { searchRerunKey } from "./search-state.ts";
import type {
  ItemLookup,
  ItemLookupSession,
  SearchHit,
  SearchOptions,
} from "./service.ts";

export interface RerunSession extends ItemLookupSession {
  search(query: string, opts?: SearchOptions): Effect.Effect<SearchHit[]>;
  readonly reruns: Stream.Stream<SearchState>;
}

export const openRerunSession = (
  lookup: Pick<ItemLookup["Service"], "openSession" | "stateChanges">,
): Effect.Effect<RerunSession, never, Scope.Scope> =>
  Effect.map(lookup.openSession, (session) => {
    let empty = false;
    return {
      search: (query, opts) =>
        Effect.tap(
          Effect.orElseSucceed(
            session.search(query, opts),
            (): SearchHit[] => [],
          ),
          (hits) =>
            Effect.sync(() => {
              empty = hits.length === 0;
            }),
        ),
      reruns: Stream.suspend(() => {
        let shown: string | null = null;
        return Stream.filter(lookup.stateChanges, (state) => {
          const key = searchRerunKey(state);
          const rerun = shown !== null && (empty || key !== shown);
          shown = key;
          return rerun;
        });
      }),
    };
  });
