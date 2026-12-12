import type { ZoteroReads } from "#contract/rpc.ts";
import type {
  UnitHit,
  UnitIndexState,
  UnitSearchAnswer,
} from "#contract/unit-search.ts";
import { Array as Arr, Effect } from "effect";
import type { Rpc, RpcGroup } from "effect/rpc";

import {
  readUnitIndexMeta,
  UNIT_PREFIX_TERMS,
  UNIT_RANKED_PER_HIT,
  UNIT_WINDOW,
  unitBuildProgress,
  unitMatch,
  unitPrefixTerms,
  unitQuery,
  unitRanges,
  unitTermText,
  unitTokens,
  unitWindow,
  unitWords,
} from "@zotlit/db/search";

import type { ReadWith } from "./item-scan.ts";

export type UnitSearchRequest = Rpc.Payload<
  Rpc.ExtractTag<RpcGroup.Rpcs<typeof ZoteroReads>, "SearchUnits">
>;

export interface UnitSearchOptions {
  readonly window?: number;
}

const RANGE_HITS = 50;

const READY: UnitIndexState = { _tag: "Ready" };

export const searchUnits = Effect.fnUntraced(function* <E>(
  readWith: ReadWith<E>,
  request: UnitSearchRequest,
  { window = UNIT_WINDOW }: UnitSearchOptions = {},
) {
  const turn: ReadWith<E> = (f) => Effect.andThen(Effect.yieldNow, readWith(f));
  const meta = yield* turn(readUnitIndexMeta);
  const state: UnitIndexState =
    meta._tag === "ready"
      ? READY
      : {
          _tag: "Building",
          ...(yield* turn((db) =>
            unitBuildProgress(db, meta._tag === "building" ? meta.cursor : 0),
          )),
        };
  const answer = (
    hits: readonly UnitHit[],
    cut: boolean,
  ): UnitSearchAnswer => ({
    hits,
    state,
    cut,
  });
  const libraryIDs = [...new Set(request.libraryIDs)];
  if (meta._tag === "outdated" || request.limit <= 0 || libraryIDs.length === 0)
    return answer([], false);
  const tokens = yield* turn((db) =>
    unitTokens(db, request.terms.map(unitTermText)),
  );
  const query = unitQuery(request.terms, tokens, request.kinds);
  if (query === null) return answer([], false);
  const { prefix } = query;
  const prefixTerms =
    prefix === null
      ? []
      : yield* turn((db) =>
          unitPrefixTerms(db, prefix.token, UNIT_PREFIX_TERMS + 1),
        );
  const { match, cut } = unitMatch(query, prefixTerms);
  const read = (take: number) =>
    turn((db) =>
      unitWindow(db, { match, libraryIDs, limit: request.limit, window, take }),
    );
  const first = yield* read(
    Math.min(window, request.limit * UNIT_RANKED_PER_HIT),
  );
  const found =
    first.rows.length < request.limit && first.ranked < first.seen
      ? yield* read(window)
      : first;
  const words = unitWords(query);
  const hits: UnitHit[] = [];
  for (const rows of Arr.chunksOf(found.rows, RANGE_HITS)) {
    const ranges = yield* turn((db) => unitRanges(db, rows, words));
    hits.push(
      ...rows.map((row, index) => ({ ...row, ranges: ranges[index] ?? {} })),
    );
  }
  return answer(hits, cut || found.seen >= window);
});
