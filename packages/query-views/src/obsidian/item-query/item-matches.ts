import type {
  QueryViewOutcome,
  QueryViewRequest,
} from "#worker/item-query/query-view.ts";
import { Effect, Layer } from "effect";

import { keyFilter } from "@zotlit/item-query";
import { ItemMatchQuery } from "@zotlit/notes/core/profile-selection/item-matches.ts";
import type {
  BatchMatches,
  MatchItem,
} from "@zotlit/notes/core/profile-selection/item-matches.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { QueryService } from "#obsidian/item-query/service.ts";
import { serializeReply } from "#worker/item-query/render.ts";

function matchesRequest(
  items: readonly MatchItem[],
  filters: readonly string[],
): QueryViewRequest {
  const formulas = Object.fromEntries(
    filters.map((filter, index) => [`match${index}`, `!!(${filter})`]),
  );
  const indexedKeys = items.map(({ key, groupID }) =>
    formatIndexedKey(key, groupID),
  );
  return {
    from: "items",
    filter: keyFilter("indexedKey", indexedKeys),
    fields: Object.keys(formulas).map((name) => `formula.${name}`),
    formulas,
    libraries: {
      mode: "selected",
      libraries: [...new Set(items.map(({ groupID }) => groupID))].map(
        (groupID) =>
          groupID === null
            ? { type: "personal" as const }
            : { type: "group" as const, groupID },
      ),
    },
  };
}

function readMatches(
  outcome: QueryViewOutcome,
  filters: readonly string[],
): BatchMatches {
  if (outcome.kind === "cancelled") return { kind: "failed" };
  if (outcome.kind === "failed")
    return { kind: "failed", diagnostic: serializeReply(outcome.diagnostic) };
  const faults = filters.map((_, index) => {
    const fault = outcome.result.formulaDiagnostics?.[`match${index}`];
    return fault && serializeReply(fault);
  });
  return {
    kind: "result",
    byKey: new Map(
      (outcome.result.rows ?? []).map((row) => [
        row.indexedKey,
        {
          matched: filters.map(
            (_, index) => row.values[`formula.match${index}`] === true,
          ),
          faults,
        },
      ]),
    ),
  };
}

export const layerItemMatchQuery = Layer.effect(
  ItemMatchQuery,
  Effect.gen(function* () {
    const query = yield* QueryService;
    return ItemMatchQuery.of({
      matches: Effect.fn("ItemMatchQuery.matches")((items, filters) =>
        Effect.map(query.run(matchesRequest(items, filters)), (outcome) =>
          readMatches(outcome, filters),
        ),
      ),
      customFieldNames: query.customFieldNames,
    });
  }),
);
