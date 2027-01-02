import type {
  ItemWritten,
  RequestFailure,
  SettingWritten,
} from "#core/zotero-writes/answers.ts";
import type { LastReadPlace } from "#core/zotero-writes/last-read.ts";
import type { DateTime } from "effect";
import { Clock, Context, Effect, Layer, Semaphore } from "effect";
import { HttpClient } from "effect/http";

import type { ZoteroDatabaseIdentity } from "@zotlit/db";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { ZoteroConnection, ZoteroReply } from "./connection.ts";

import { lastReadOf, lastReadPlaceOf } from "#core/zotero-writes/last-read.ts";

export interface PdfReadUse {
  readonly attachmentKey: string;
  readonly instant: DateTime.Utc;
  /** Of the database that the attachment was found in. */
  readonly serverID: string | null;
}

export class LastReads extends Context.Service<
  LastReads,
  {
    /**
     * Gives the time of a read to the first Zotero that can take it, and drops
     * the read when none can.
     */
    readonly record: (read: PdfReadUse) => Effect.Effect<void>;
  }
>()("zotlit/zotero-writes/LastReads") {}

export type LastReadConnect = Effect.Effect<
  ZoteroConnection | null,
  never,
  HttpClient.HttpClient
>;

const TIMEOUT = "1 minute";

type Held =
  | {
      readonly kind: "held";
      readonly lastRead: number;
      readonly version: number;
    }
  | { readonly kind: "no-item" }
  | RequestFailure;

const answerWith =
  <A, B>(answerOf: (answer: A) => B) =>
  ({ answer, pauseMs }: ZoteroReply<A>): ZoteroReply<B> => ({
    answer: answerOf(answer),
    pauseMs,
  });

const numberOf = (value: unknown) => (typeof value === "number" ? value : 0);

const readAt = (zotero: ZoteroConnection, place: LastReadPlace) =>
  place.kind === "item"
    ? Effect.map(
        zotero.readItem(place.key),
        answerWith((now): Held =>
          now.kind === "item"
            ? {
                kind: "held",
                lastRead: numberOf(now.item.data.lastRead),
                version: now.item.version,
              }
            : now,
        ),
      )
    : Effect.map(
        zotero.readSetting(place.name),
        answerWith((now): Held =>
          now.kind === "setting"
            ? {
                kind: "held",
                lastRead: numberOf(now.value),
                version: now.version,
              }
            : now,
        ),
      );

const outcomeOf = ({ kind }: ItemWritten | SettingWritten) =>
  kind === "item" || kind === "unchanged" ? "written" : kind;

const writeAt = (
  zotero: ZoteroConnection,
  place: LastReadPlace,
  { lastRead, version }: { lastRead: number; version: number },
) =>
  place.kind === "item"
    ? Effect.map(
        zotero.writeItems(place.key, [{ key: place.key, version, lastRead }]),
        answerWith(([written]) => outcomeOf(written!)),
      )
    : Effect.map(
        zotero.writeSetting(place.name, { value: lastRead, version }),
        answerWith(outcomeOf),
      );

const ownsDatabase = (
  { target }: ZoteroConnection,
  { serverID, userID }: ZoteroDatabaseIdentity,
) => target === serverID || target === userID;

const makeLastReads = Effect.fnUntraced(function* (
  targets: readonly LastReadConnect[],
) {
  const http = yield* HttpClient.HttpClient;
  const reads = yield* ZoteroReads;
  const turns = yield* Semaphore.make(1);
  const pausedUntil = new Map<ZoteroConnection["target"], number>();

  const isPaused = ({ target }: ZoteroConnection) =>
    Effect.map(
      Clock.currentTimeMillis,
      (now) => now < (pausedUntil.get(target) ?? 0),
    );
  const honorPause = Effect.fnUntraced(function* <A>(
    { target }: ZoteroConnection,
    { answer, pauseMs }: ZoteroReply<A>,
  ) {
    if (pauseMs !== null)
      pausedUntil.set(target, (yield* Clock.currentTimeMillis) + pauseMs);
    return answer;
  });

  /** Tells why this Zotero cannot take the read, or `null` when it has it. */
  const give = Effect.fnUntraced(function* (
    connect: LastReadConnect,
    {
      place,
      lastRead,
      database,
    }: {
      place: LastReadPlace;
      lastRead: number;
      database: ZoteroDatabaseIdentity;
    },
  ) {
    const zotero = yield* connect;
    if (!zotero) return "unavailable";
    if (!ownsDatabase(zotero, database)) return "resolved source differs";
    if (!(yield* zotero.writesMyLibrary)) return "unauthorized";
    if (yield* isPaused(zotero)) return "busy";

    const reply = yield* readAt(zotero, place);
    const held = yield* honorPause(zotero, reply);
    if (held.kind !== "held") return held.kind;
    if (held.lastRead >= lastRead) {
      yield* Effect.logTrace("Zotero holds a read as late as this one");
      return null;
    }
    if (yield* isPaused(zotero)) return "busy";
    const { version } = held;
    const written = yield* writeAt(zotero, place, { lastRead, version });
    const outcome = yield* honorPause(zotero, written);
    yield* Effect.logTrace("Read write-back outcome").pipe(
      Effect.annotateLogs({ outcome }),
    );
    return outcome === "written" ? null : outcome;
  });

  return LastReads.of({
    record: Effect.fn("LastReads.record")(
      function* ({ attachmentKey, instant, serverID }) {
        const place = lastReadPlaceOf(attachmentKey);
        if (!place) return;
        const database = yield* Effect.scoped(
          Effect.flatMap(reads.snapshot, (snapshot) =>
            snapshot.DatabaseIdentity({}),
          ),
        );
        const skipped = (reason: string) =>
          Effect.logTrace("Read write-back skipped").pipe(
            Effect.annotateLogs({ reason }),
          );
        if (database.serverID !== serverID)
          return yield* skipped("resolved source differs");
        const read = { place, lastRead: lastReadOf(instant), database };
        for (const connect of targets) {
          const reason = yield* give(connect, read);
          if (reason === null) return;
          yield* skipped(reason);
        }
      },
      (work, { attachmentKey }) =>
        work.pipe(
          Effect.timeout(TIMEOUT),
          (given) => turns.withPermit(given),
          Effect.provideService(HttpClient.HttpClient, http),
          recover(
            (cause) =>
              Effect.logDebug("Could not write this read Use to Zotero", cause),
            Effect.void,
          ),
          Effect.annotateLogs({ attachmentKey }),
        ),
      withLogCategory("last-read"),
    ),
  });
});

/** `targets` in the order in which they get a read. */
export const layerLastReads = (targets: readonly LastReadConnect[]) =>
  Layer.effect(LastReads, makeLastReads(targets));
