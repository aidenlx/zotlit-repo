import type { NotifierType } from "#kit/notifier.ts";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Queue,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";

import { ApplicationBlur } from "#kit/application-blur.ts";
import { ZoteroDB } from "#kit/db.ts";
import { getLogger } from "#kit/log.ts";
import { ZoteroNotifier } from "#kit/notifier.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const logger = getLogger(["zotlit", "zotero", "notify", "freshness"]);

const DEBOUNCE_MS = 500;
const MAX_WAIT_MS = 10_000;
const PREF = "extensions.zotlit.wal-checkpoint";
const RETRY_MS = 200;
const RETRIES_END_MS = 30_000;

const TRIGGER_TYPES: NotifierType[] = [
  "item",
  "item-tag",
  "tag",
  "collection",
  "collection-item",
  "trash",
  "group",
];

type LastRun = { at: Date; result: "done" | "failed" } | null;

export type WalCheckpointStatus =
  | { active: true; automaticEnabled: boolean; lastRun: LastRun }
  | { active: false; reason: "not-wal" | "probe-failed"; lastRun: null };

export type ManualCheckpointOutcome =
  | "done"
  | "in-use"
  | "failed"
  | "unavailable";

export class WalCheckpoint extends Context.Service<
  WalCheckpoint,
  {
    readonly status: Effect.Effect<WalCheckpointStatus>;
    /** Emits after each run, automatic or manual. */
    readonly changes: Stream.Stream<void>;
    readonly writeNow: Effect.Effect<ManualCheckpointOutcome>;
    /**
     * The automatic run at once, for a change that Obsidian reads next. A
     * transaction of Zotero can stop it: it then runs again until the database
     * file has each change, for half a minute at most.
     */
    readonly writeChanges: Effect.Effect<void>;
    /** Waits for the automatic run in progress, if one is. */
    readonly settled: Effect.Effect<void>;
  }
>()("zotlit/zotero/WalCheckpoint") {}

type Wake = "write" | "blur";

export const layerWalCheckpoint = Layer.effect(
  WalCheckpoint,
  Effect.gen(function* () {
    const db = yield* ZoteroDB;
    const prefs = yield* CompanionPrefs;
    const inactive = yield* db.query("PRAGMA journal_mode").pipe(
      Effect.map((rows) => {
        const mode: unknown = rows[0]?.["journal_mode"];
        if (mode === "wal") return undefined;
        logger.debug("journal mode is not wal, checkpoints inactive", {
          journalMode: mode,
        });
        return "not-wal" as const;
      }),
      Effect.catch((error) =>
        Effect.sync(() => {
          logger.warn("journal mode probe failed, checkpoints inactive", {
            error: error.cause,
          });
          return "probe-failed" as const;
        }),
      ),
    );

    const lastRun = yield* SubscriptionRef.make<LastRun>(null);
    const record = (result: "done" | "failed") =>
      Effect.flatMap(Clock.currentTimeMillis, (now) =>
        SubscriptionRef.set(lastRun, { at: new Date(now), result }),
      );
    const running = yield* Semaphore.make(1);

    const checkpoint = Effect.gen(function* () {
      if (prefs.read(PREF) === false) {
        logger.debug("wal checkpoint skipped, preference is off", {
          pref: PREF,
        });
        return true;
      }
      return yield* db.query("PRAGMA wal_checkpoint(PASSIVE)").pipe(
        Effect.flatMap((rows) => {
          const row = rows[0];
          logger.debug("wal checkpoint done", {
            busy: row?.["busy"],
            log: row?.["log"],
            checkpointed: row?.["checkpointed"],
          });
          return Effect.as(
            record("done"),
            !row?.["busy"] && row?.["checkpointed"] === row?.["log"],
          );
        }),
        Effect.catch((error) => {
          logger.warn("wal checkpoint failed", { error: error.cause });
          return Effect.as(record("failed"), false);
        }),
      );
    });
    const runOnce = Semaphore.withPermits(running, 1)(checkpoint);

    const writeChanges = Effect.gen(function* () {
      if (inactive !== undefined) return;
      const end = (yield* Clock.currentTimeMillis) + RETRIES_END_MS;
      while (!(yield* runOnce)) {
        if ((yield* Clock.currentTimeMillis) >= end) return;
        yield* Effect.sleep(RETRY_MS);
      }
    });

    const pipeline = (wake: Queue.Dequeue<Wake>) =>
      Effect.gen(function* () {
        if ((yield* Queue.take(wake)) === "blur") return;
        const deadline = (yield* Clock.currentTimeMillis) + MAX_WAIT_MS;
        while (true) {
          const now = yield* Clock.currentTimeMillis;
          const wait = Math.min(DEBOUNCE_MS, deadline - now);
          const next = yield* Queue.take(wake).pipe(Effect.timeoutOption(wait));
          if (Option.isNone(next)) break;
          if (next.value === "blur") {
            logger.debug("accelerated freshness pipeline on application blur");
            break;
          }
        }
        yield* runOnce;
      }).pipe(Effect.forever);

    if (inactive === undefined) {
      const wake = yield* Queue.unbounded<Wake>();
      const blur = yield* ApplicationBlur;
      yield* blur.observe(() => Queue.offerUnsafe(wake, "blur"));
      const notifier = yield* ZoteroNotifier;
      const id = yield* notifier.observe(
        TRIGGER_TYPES,
        "zotlit-notify-freshness",
        () => Queue.offerUnsafe(wake, "write"),
      );
      yield* Effect.forkScoped(pipeline(wake));
      logger.debug("registered freshness pipeline", { id });
    }
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => logger.debug("unregistered freshness pipeline")),
    );

    const writeNow: Effect.Effect<ManualCheckpointOutcome> =
      inactive !== undefined
        ? Effect.succeed("unavailable")
        : db.query("PRAGMA wal_checkpoint(TRUNCATE)").pipe(
            Effect.flatMap((rows) => {
              const outcome: ManualCheckpointOutcome = rows[0]?.["busy"]
                ? "in-use"
                : "done";
              logger.debug("manual wal checkpoint finished", { outcome });
              return outcome === "done"
                ? Effect.as(record("done"), outcome)
                : Effect.as(
                    SubscriptionRef.update(lastRun, (run) => run),
                    outcome,
                  );
            }),
            Effect.catch((error) => {
              logger.warn("manual wal checkpoint failed", {
                error: error.cause,
              });
              return Effect.as(record("failed"), "failed" as const);
            }),
          );

    return {
      status: Effect.map(SubscriptionRef.get(lastRun), (run) =>
        inactive !== undefined
          ? { active: false, reason: inactive, lastRun: null }
          : {
              active: true,
              automaticEnabled: prefs.read(PREF) !== false,
              lastRun:
                run === null
                  ? null
                  : { at: new Date(run.at), result: run.result },
            },
      ),
      changes: Stream.drop(SubscriptionRef.changes(lastRun), 1).pipe(
        Stream.as(undefined),
      ),
      writeNow,
      writeChanges,
      settled: Semaphore.withPermits(running, 1)(Effect.void),
    };
  }),
);
