import type { ZoteroReadsClient } from "#contract/rpc.ts";
import type { QueryJobRunner } from "#worker/handlers.ts";
import { Effect, Stream } from "effect";

import { readSearch } from "@zotlit/item-query";
import type {
  FoundUnits,
  SearchKind,
  SearchRequest,
  UnitMarks,
} from "@zotlit/item-query";

import { unitsBuilt } from "./unit-library.ts";

export const findRequest = (
  search: string,
  {
    libraryIDs = [1],
    kinds = ["annotation", "note", "abstract"],
  }: {
    readonly libraryIDs?: readonly number[];
    readonly kinds?: readonly SearchKind[];
  } = {},
): SearchRequest => {
  const read = readSearch(search);
  return {
    terms: "problem" in read ? [] : read.terms,
    libraryIDs,
    kinds,
    hit: null,
  };
};

export const findJobs: QueryJobRunner = {
  run: ({ command }, { search }) =>
    Effect.gen(function* () {
      const request = JSON.parse(command) as SearchRequest;
      const found = yield* search!.find(request);
      const marks = yield* search!.marks({
        terms: request.terms,
        units: found.hits,
      });
      return { command, ...found, marks };
    }),
  answer: () => Stream.empty,
  cancelled: ({ command }) => ({ command }),
};

export const findIn = (reads: ZoteroReadsClient, request: SearchRequest) =>
  Effect.map(
    reads.ItemQuery({ job: { id: "find", command: JSON.stringify(request) } }),
    (answer) =>
      answer as typeof answer &
        FoundUnits & { readonly marks: readonly UnitMarks[] },
  );

export const findsBuilt = (reads: ZoteroReadsClient) =>
  unitsBuilt(
    reads,
    Effect.map(findIn(reads, findRequest("")), ({ indexes }) => indexes),
  );
