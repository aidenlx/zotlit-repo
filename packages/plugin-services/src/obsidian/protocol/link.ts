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

import { LinkOutcome, refuse } from "./outcome.ts";

import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { LibrarySource } from "#obsidian/library-source/service.ts";

class ProtocolQueryInvalid extends Schema.TaggedError<
  ProtocolQueryInvalid,
  { readonly brand: unique symbol }
>()("ProtocolQueryInvalid", {
  cause: Schema.Defect(),
}) {}

interface ProtocolQueryOptions<Query> {
  action: string;
  parse: (data: Record<string, unknown>) => Query;
}

export function decodeProtocolQuery<Query>(
  data: ObsidianProtocolData,
  { action, parse }: ProtocolQueryOptions<Query>,
): Effect.Effect<Result.Result<Query, LinkOutcome>> {
  return Effect.try({
    try: () => Result.succeed(parse(data)),
    catch: (cause) => ProtocolQueryInvalid.make({ cause }),
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Invalid protocol query").pipe(
        Effect.annotateLogs({ action, error: error.cause }),
        Effect.as(refuse(LinkOutcome.InvalidLink())),
      ),
    ),
    withLogCategory("protocol"),
  );
}

export function parseProtocolData<Query extends { sourceId: string }>(
  data: ObsidianProtocolData,
  options: ProtocolQueryOptions<Query>,
): Effect.Effect<Result.Result<Query, LinkOutcome>, never, ZoteroPref> {
  const { action } = options;
  return Effect.gen(function* () {
    const decoded = yield* decodeProtocolQuery(data, options);
    if (Result.isFailure(decoded)) return decoded;
    const parsed = decoded.success;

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

    return decoded;
  }).pipe(withLogCategory("protocol"));
}

export const databaseReady = Effect.fn("protocol.databaseReady")(function* (
  zoteroReads: Pick<ZoteroReads["Service"], "changes">,
  action: string,
) {
  const settled = yield* Stream.runHead(
    Stream.filter(zoteroReads.changes, (state) => state.state !== "loading"),
  );
  if (Option.isSome(settled) && readsReadable(settled.value)) return true;
  yield* Effect.logWarning("Protocol handler: database not ready").pipe(
    Effect.annotateLogs({ action }),
    withLogCategory("protocol"),
  );
  return false;
});

export const resolveProtocolItem = Effect.fn("protocol.resolveProtocolItem")(
  function* (query: { item: number }, action: string) {
    const zoteroReads = yield* ZoteroReads;
    if (!(yield* databaseReady(zoteroReads, action)))
      return refuse(LinkOutcome.DatabaseUnavailable());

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
