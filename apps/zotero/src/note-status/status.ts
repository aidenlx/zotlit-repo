import { Clock, Context, Effect, Layer, Ref, Schema } from "effect";

import { ClientUpdateRequired } from "@zotlit/cloud-contract";
import { failureFacts } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";

import { ItemTree } from "#kit/item-tree.ts";
import { makeObsidianApiClient } from "#kit/obsidian-api-client.ts";
import { notifyUrl } from "#notify/shared.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const REQUEST_TIMEOUT = "60 seconds";
const STALE_AFTER_MS = 5000;

const log = withLogCategory("note-status");

class RefreshFailed extends Schema.TaggedError<
  RefreshFailed,
  { readonly brand: unique symbol }
>()("RefreshFailed", {
  reason: Schema.Literals(["protocol-mismatch", "failed"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class NoteStatus extends Context.Service<
  NoteStatus,
  {
    /** Plain: Zotero reads a cell in one synchronous call. */
    readonly hasNote: (indexedKey: string) => boolean;
    readonly refresh: Effect.Effect<
      { readonly notedCount: number },
      RefreshFailed
    >;
    readonly refreshIfStale: Effect.Effect<void>;
  }
>()("zotlit/zotero/NoteStatus") {}

export const layerNoteStatusState = (version: string) =>
  Layer.effect(
    NoteStatus,
    Effect.gen(function* () {
      const client = yield* makeObsidianApiClient(version);
      const itemTree = yield* ItemTree;
      const prefs = yield* CompanionPrefs;
      const notedKeys = yield* Ref.make<ReadonlySet<string>>(new Set());
      const lastRequest = yield* Ref.make(Number.NEGATIVE_INFINITY);

      const refresh = Effect.gen(function* () {
        if (notifyUrl(prefs) === undefined) {
          yield* Effect.logDebug("no notify URL configured");
          return yield* RefreshFailed.make({ reason: "failed" });
        }
        const now = yield* Clock.currentTimeMillis;
        yield* Ref.set(lastRequest, now);
        const keys = yield* client.literatureNotes.status().pipe(
          Effect.mapBoth({
            onSuccess: ({ keys }) => keys,
            onFailure: (error) =>
              Schema.is(ClientUpdateRequired)(error)
                ? RefreshFailed.make({ reason: "protocol-mismatch" })
                : RefreshFailed.make({ reason: "failed", cause: error }),
          }),
          Effect.timeout(REQUEST_TIMEOUT),
          Effect.mapError((error) =>
            Schema.is(RefreshFailed)(error)
              ? error
              : RefreshFailed.make({ reason: "failed", cause: error }),
          ),
        );
        yield* Ref.set(notedKeys, new Set(keys));
        yield* itemTree.refreshColumns;
        yield* Effect.logInfo("refreshed note status").pipe(
          Effect.annotateLogs({ count: keys.length }),
        );
        return { notedCount: keys.length };
      }).pipe(log);

      return NoteStatus.of({
        hasNote: (indexedKey) => Ref.getUnsafe(notedKeys).has(indexedKey),
        refresh,
        refreshIfStale: Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (now - (yield* Ref.get(lastRequest)) < STALE_AFTER_MS) return;
          yield* refresh;
        }).pipe(
          Effect.catch((error) =>
            Effect.logDebug("background note-status refresh failed").pipe(
              Effect.annotateLogs({
                reason: error.reason,
                ...failureFacts(error),
              }),
            ),
          ),
          log,
        ),
      });
    }),
  );
