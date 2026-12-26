import { Effect, Option, Result, Schema, Stream } from "effect";
import type { ObsidianProtocolData } from "obsidian";

import type { ItemRef } from "@zotlit/db";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { protocolSourceMatches } from "@zotlit/protocol";
import { readDisplayRef } from "@zotlit/zotero-reads/client/display-ref.ts";
import {
  ZoteroReads,
  readsReadable,
} from "@zotlit/zotero-reads/client/service.ts";

import type { DatabaseProblem } from "./outcome.ts";
import { LinkOutcome, refuse } from "./outcome.ts";

import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { LibrarySource } from "#obsidian/library-source/service.ts";

class ProtocolQueryInvalid extends Schema.TaggedError<
  ProtocolQueryInvalid,
  { readonly brand: unique symbol }
>()("ProtocolQueryInvalid", {
  cause: Schema.Defect(),
}) {}

export function parseProtocolData<Query extends { sourceId: string }>(
  data: ObsidianProtocolData,
  options: {
    action: string;
    parse: (data: Record<string, unknown>) => Query;
  },
): Effect.Effect<Result.Result<Query, LinkOutcome>, never, ZoteroPref> {
  const { action, parse } = options;
  return Effect.gen(function* () {
    const parsed = yield* Effect.try({
      try: () => parse(data),
      catch: (cause) => ProtocolQueryInvalid.make({ cause }),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Invalid protocol query").pipe(
          Effect.annotateLogs({ action, error: error.cause }),
          Effect.as(null),
        ),
      ),
    );
    if (!parsed) return refuse(LinkOutcome.InvalidLink());

    const { acceptedSourceIds } = yield* (yield* ZoteroPref).current;
    if (!protocolSourceMatches(parsed, acceptedSourceIds)) {
      yield* Effect.logWarning("Protocol source id mismatch").pipe(
        Effect.annotateLogs({
          action,
          received: parsed.sourceId,
          expected: acceptedSourceIds,
        }),
      );
      return refuse(LinkOutcome.ForeignSource());
    }

    const source = yield* Effect.serviceOption(LibrarySource);
    if (Option.isSome(source) && source.value.active !== "file") {
      yield* Effect.logWarning(
        "A link from Zotero on this computer acts on library content, and the online library is the source",
      ).pipe(Effect.annotateLogs({ action }));
      return refuse(LinkOutcome.NeedsLocalZotero());
    }

    return Result.succeed(parsed);
  }).pipe(withLogCategory("protocol"));
}

export const databaseProblem = Effect.fn("protocol.databaseProblem")(function* (
  zoteroReads: Pick<ZoteroReads["Service"], "changes">,
  action: string,
): Effect.fn.Return<DatabaseProblem | null> {
  const settled = yield* Stream.runHead(
    Stream.filter(zoteroReads.changes, (state) => state.state !== "loading"),
  );
  if (Option.isSome(settled) && readsReadable(settled.value)) return null;
  yield* Effect.logWarning("Protocol handler: database not ready").pipe(
    Effect.annotateLogs({ action }),
    withLogCategory("protocol"),
  );
  return Option.isSome(settled) ? { pack: settled.value.error?.pack } : {};
});

export const resolveProtocolItem = Effect.fn("protocol.resolveProtocolItem")(
  function* (query: { item: number }, action: string) {
    const zoteroReads = yield* ZoteroReads;
    const problem = yield* databaseProblem(zoteroReads, action);
    if (problem) return refuse(LinkOutcome.DatabaseUnavailable(problem));

    const ref = yield* readDisplayRef(zoteroReads.reads, query.item);
    if (!ref) {
      yield* Effect.logWarning("Protocol handler: item not found").pipe(
        Effect.annotateLogs({ action, itemID: query.item }),
        withLogCategory("protocol"),
      );
      return refuse(LinkOutcome.ItemNotFound());
    }

    const { itemID, libraryID, key, groupID, indexedKey } = ref;
    const item: ItemRef = { itemID, libraryID, key, groupID, indexedKey };
    return Result.succeed(item);
  },
);
