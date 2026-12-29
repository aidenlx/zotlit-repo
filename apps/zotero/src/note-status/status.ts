import { Clock, Context, Effect, Layer, Ref, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
} from "effect/http";

import {
  noteStatusResponseSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
} from "@zotlit/protocol";
import { failureFacts } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";

import { ItemTree } from "#kit/item-tree.ts";
import { notifyUrl } from "#notify/shared.ts";
import { sourceReader } from "#notify/source.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const REQUEST_TIMEOUT = "10 seconds";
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

export const layerNoteStatusState = Layer.effect(
  NoteStatus,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const itemTree = yield* ItemTree;
    const prefs = yield* CompanionPrefs;
    const readSource = yield* sourceReader;
    const notedKeys = yield* Ref.make<ReadonlySet<string>>(new Set());
    const lastRequest = yield* Ref.make(Number.NEGATIVE_INFINITY);

    const requestKeys = Effect.fnUntraced(function* (base: string) {
      const request = yield* Effect.try({
        try: () =>
          HttpClientRequest.get(new URL("/literature-notes", base)).pipe(
            HttpClientRequest.setHeaders({
              [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
              [SOURCE_ID_HEADER]: readSource().sourceId,
            }),
          ),
        catch: (cause) => RefreshFailed.make({ reason: "failed", cause }),
      });
      const response = yield* client.execute(request);
      if (response.status === 426)
        return yield* RefreshFailed.make({ reason: "protocol-mismatch" });
      if (
        response.status === 204 ||
        response.status < 200 ||
        response.status > 299
      )
        return yield* RefreshFailed.make({ reason: "failed" });
      const { keys } = yield* HttpIncomingMessage.schemaBodyJson(
        noteStatusResponseSchema,
      )(response);
      return keys;
    });

    const refresh = Effect.gen(function* () {
      const base = notifyUrl(prefs);
      if (base === undefined) {
        yield* Effect.logDebug("no notify URL configured");
        return yield* RefreshFailed.make({ reason: "failed" });
      }
      const now = yield* Clock.currentTimeMillis;
      yield* Ref.set(lastRequest, now);
      const keys = yield* requestKeys(base).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.mapError((error) =>
          error._tag === "RefreshFailed"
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
