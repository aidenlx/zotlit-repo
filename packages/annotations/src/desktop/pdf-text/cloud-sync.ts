import type {
  PdfTextSyncState,
  StartRefusal,
} from "#obsidian/pdf-text/cloud-sync.ts";
import {
  Array as Arr,
  Clock,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";

import { RECORD_VERSION } from "@zotlit/db/pdf-record";
import type {
  CloudPdfTextCalls,
  CloudTextProblem,
  LibraryCopyStatus,
  PdfInCloud,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import {
  CloudPdfTexts,
  CloudTextRefused,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { forkAfterGraph } from "@zotlit/plugin-kernel/graph-built.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import {
  makeNextGap,
  makeWake,
  pollUntil,
  sleepUntil,
  waits,
} from "@zotlit/shared/wait";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { PdfWithText } from "@zotlit/zotero-reads/contract/rpc.ts";

import { PdfTextSync } from "#obsidian/pdf-text/cloud-sync.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";

export const SYNC_CHOICE_KEY = "zotlit-pdf-text-sync";

const SyncChoice = Schema.TaggedUnion({
  Pressed: { to: Schema.Literals(["on", "off"]) },
  Starting: { account: Schema.String },
  Sending: { account: Schema.String, syncId: Schema.String },
  Removing: {
    account: Schema.String,
    syncId: Schema.NullOr(Schema.String),
  },
});
type SyncChoice = typeof SyncChoice.Type;
const decodeChoice = Schema.decodeUnknownOption(SyncChoice);

const GATHER_NEW_TEXTS_FOR = "30 seconds";
const RECHECK_CLOUD_AFTER = Duration.minutes(30);

const RETRY_AFTER: Record<CloudTextProblem, Duration.Input> = {
  "sync-ended": 0,
  busy: "15 seconds",
  "not-in-copy": "15 seconds",
  "not-kept": "30 minutes",
  version: "30 minutes",
  "no-plan": "30 minutes",
  "no-zotero": "30 minutes",
  "library-too-large": "30 minutes",
  "too-many": "1 minute",
  unavailable: "1 minute",
  offline: "1 minute",
  "signed-out": "1 minute",
  failed: "5 minutes",
};

const isRemoval = (choice: SyncChoice) =>
  choice._tag === "Removing" ||
  (choice._tag === "Pressed" && choice.to === "off");

const isStartRefusal = (problem: CloudTextProblem): problem is StartRefusal =>
  problem === "no-plan" ||
  problem === "no-zotero" ||
  problem === "library-too-large";

type SentPdf = PdfWithText & PdfInCloud;
const isSent = (pdf: PdfWithText): pdf is SentPdf => pdf.library !== null;

const nameOf = ({ library: { type, id }, key, md5 }: SentPdf) =>
  `${type} ${id} ${key} ${md5}`;

type Outcome = CloudTextRefused | LibraryCopyStatus | null;

const OFF: PdfTextSyncState = { _tag: "Off", because: null };

const layerNoSync = Layer.succeed(
  PdfTextSync,
  PdfTextSync.of({
    signedIn: Effect.succeed(false),
    state: Effect.succeed(OFF),
    changes: Stream.make(OFF),
    turnOn: Effect.void,
    turnOffAndDeleteTexts: Effect.void,
  }),
);

const layerSyncWith = (cloud: CloudPdfTextCalls) =>
  Layer.effect(
    PdfTextSync,
    Effect.gen(function* () {
      const { reads } = yield* ZoteroReads;
      const reading = yield* PdfTextReading;
      const storage = yield* DeviceStorage;
      const { userReturns } = yield* LibrarySource;

      const untilNetworkReturns = makeWake(
        Stream.fromEventListener(window, "online"),
      );
      const untilUserReturns = makeWake(userReturns);
      const wakes: Partial<
        Record<CloudTextProblem, ReturnType<typeof makeWake>>
      > = {
        offline: untilNetworkReturns,
        unavailable: untilNetworkReturns,
        "no-plan": untilUserReturns,
        "no-zotero": untilUserReturns,
        "library-too-large": untilUserReturns,
      };
      const waitAfter = (
        { problem, retryAt }: CloudTextRefused,
        sleep = Effect.sleep(RETRY_AFTER[problem]),
      ) =>
        retryAt === undefined
          ? (wakes[problem]?.(sleep) ?? sleep)
          : sleepUntil(retryAt);

      let choice = yield* storage.load(SYNC_CHOICE_KEY).pipe(
        Effect.map((stored) => Option.getOrNull(decodeChoice(stored))),
        Effect.catch((error) =>
          Effect.logWarning(
            "The choice to sync PDF text could not be read",
          ).pipe(Effect.annotateLogs({ error }), Effect.as(null)),
        ),
      );
      const keep = (next: SyncChoice | null) =>
        Effect.andThen(
          storage.save(SYNC_CHOICE_KEY, next),
          Effect.sync(() => {
            choice = next;
          }),
        );

      const state = yield* SubscriptionRef.make<PdfTextSyncState>(
        choice === null
          ? OFF
          : isRemoval(choice)
            ? { _tag: "Purging" }
            : { _tag: "Waiting", for: "answer" },
      );
      const show = (next: PdfTextSyncState) => SubscriptionRef.set(state, next);
      const turns = yield* SubscriptionRef.make(0);
      const follow = SubscriptionRef.update(turns, (count) => count + 1);
      let pressedOff = false;
      const woken = yield* Queue.sliding<void>(1);

      const inCloud = new Set<string>();
      const notKept = new Set<string>();

      const sendText = Effect.fnUntraced(function* (
        syncId: string,
        pdfs: Arr.NonEmptyReadonlyArray<SentPdf>,
      ) {
        const { textID, md5, pageCount, textPages } = pdfs[0];
        const parts = yield* reads.PdfRecordParts({ textID });
        if (parts.length === 0) return "no-longer-stored" as const;
        return yield* cloud
          .upload(
            { syncId, recordVersion: RECORD_VERSION },
            { md5, pageCount, textPages, pdfs, parts },
          )
          .pipe(
            Effect.as("kept" as const),
            Effect.catchIf(
              ({ problem }) =>
                problem === "not-kept" || problem === "not-in-copy",
              ({ problem }) => Effect.succeed(problem),
            ),
          );
      });

      const ownAccount = Effect.gen(function* () {
        const account = yield* cloud.accountId;
        if (choice?._tag === "Pressed")
          yield* keep(
            choice.to === "on"
              ? { _tag: "Starting", account }
              : { _tag: "Removing", account, syncId: null },
          );
        else if (choice?.account !== account)
          return yield* CloudTextRefused.make({ problem: "signed-out" });
        return account;
      });

      const startSync = Effect.fnUntraced(function* (account: string) {
        const syncId = yield* cloud.startOrJoin;
        yield* keep({ _tag: "Sending", account, syncId });
        return syncId;
      });

      const round = Effect.gen(function* () {
        const account = yield* ownAccount;
        const syncId =
          choice?._tag === "Sending"
            ? choice.syncId
            : yield* startSync(account);
        const texts = yield* reads.PdfsWithText();
        if (texts.length === 0)
          return yield* show({ _tag: "Waiting", for: "texts" });
        const pdfs = texts.filter((pdf) => isSent(pdf));
        const unknown = pdfs.filter((pdf) => {
          const name = nameOf(pdf);
          return !inCloud.has(name) && !notKept.has(name);
        });
        const { missing, notInCopy } =
          unknown.length === 0
            ? { missing: [], notInCopy: [] }
            : yield* cloud.check(
                { syncId, recordVersion: RECORD_VERSION },
                unknown,
              );
        const unheld = new Set([...missing, ...notInCopy]);
        for (const pdf of unknown)
          if (!unheld.has(pdf)) inCloud.add(nameOf(pdf));
        const countIn = (names: ReadonlySet<string>) =>
          pdfs.filter((pdf) => names.has(nameOf(pdf))).length;
        let done = countIn(inCloud);
        let absent = texts.length - pdfs.length + notInCopy.length;
        const total = done + missing.length;
        for (const sameText of Map.groupBy(
          missing,
          ({ md5 }) => md5,
        ).values()) {
          if (!Arr.isReadonlyArrayNonEmpty(sameText)) continue;
          yield* show({ _tag: "Uploading", done, total });
          const answer = yield* sendText(syncId, sameText);
          if (answer === "kept") done += sameText.length;
          if (answer === "not-in-copy") absent += sameText.length;
          for (const pdf of sameText) {
            if (answer === "kept") inCloud.add(nameOf(pdf));
            if (answer === "not-kept") notKept.add(nameOf(pdf));
          }
        }
        yield* show({
          _tag: "Ready",
          inCloud: done,
          notInCopy: absent,
          notKept: countIn(notKept),
        });
      });

      const outcomeOfRound = (beforeNewCopy: Effect.Effect<void>) =>
        round.pipe(
          Effect.as(null),
          Effect.catch((error) =>
            error._tag === "CloudTextRefused"
              ? Effect.succeed(error)
              : Effect.logWarning(
                  "The text of the PDFs could not be sent",
                ).pipe(
                  Effect.annotateLogs({ problem: error.message, error }),
                  Effect.as(CloudTextRefused.make({ problem: "failed" })),
                ),
          ),
          Effect.flatMap((refused): Effect.Effect<Outcome> => {
            if (refused?.problem === "busy") return Effect.succeed("syncing");
            if (refused?.problem === "not-in-copy")
              return Effect.andThen(beforeNewCopy, cloud.copyLibrary).pipe(
                Effect.catch((error) => Effect.succeed(error)),
              );
            return Effect.succeed(refused);
          }),
        );

      const waitForCopy = Effect.fnUntraced(
        function* (status: LibraryCopyStatus, backOff: Effect.Effect<void>) {
          const ended =
            status === "syncing"
              ? yield* pollUntil(cloud.libraryCopy, {
                  until: (now) => now !== "syncing",
                  wait: waits.remoteJob,
                })
              : status;
          if (ended === "ready") return true;
          yield* backOff;
          return false;
        },
        (waiting, _status, backOff) =>
          waiting.pipe(
            Effect.catch((refused) =>
              Effect.as(waitAfter(refused, backOff), false),
            ),
          ),
      );

      let recheckAt = 0;
      const scheduleRecheck = Effect.map(Clock.currentTimeMillis, (now) => {
        recheckAt = now + Duration.toMillis(RECHECK_CLOUD_AFTER);
      });

      const nextRound = Effect.gen(function* () {
        yield* Effect.sleep(GATHER_NEW_TEXTS_FOR);
        const untilRecheck = recheckAt - (yield* Clock.currentTimeMillis);
        if (untilRecheck > 0) {
          const changed = yield* Effect.timeoutOption(
            Queue.take(woken),
            untilRecheck,
          );
          if (Option.isSome(changed)) return;
        }
        yield* scheduleRecheck;
        inCloud.clear();
        const now = yield* SubscriptionRef.get(state);
        if (now._tag === "Ready" && now.notInCopy > 0)
          yield* Effect.ignore(cloud.copyLibrary);
      });

      const end = (because: "sync-ended" | "deleted" | StartRefusal) =>
        Effect.andThen(keep(null), show({ _tag: "Off", because }));

      const send = Effect.gen(function* () {
        inCloud.clear();
        yield* scheduleRecheck;
        yield* show({ _tag: "Waiting", for: "answer" });
        let backOff = yield* makeNextGap(waits.remoteRetry);
        let copyWasReady = false;
        for (;;) {
          const outcome: Outcome = yield* outcomeOfRound(
            copyWasReady ? backOff : Effect.void,
          );
          if (outcome === null) {
            backOff = yield* makeNextGap(waits.remoteRetry);
            yield* nextRound;
            continue;
          }
          if (typeof outcome === "string") {
            yield* show({ _tag: "Waiting", for: "library" });
            copyWasReady = yield* waitForCopy(outcome, backOff);
            continue;
          }
          const { problem } = outcome;
          if (
            problem === "sync-ended" ||
            (choice?._tag === "Starting" && isStartRefusal(problem))
          )
            return yield* end(problem);
          if (problem === "signed-out") return yield* show(OFF);
          if (problem !== "too-many") yield* show({ _tag: "Failed", problem });
          yield* waitAfter(outcome);
        }
      });

      const removeIfStillOurSync = Effect.gen(function* () {
        const running = yield* cloud.runningSyncId;
        const own = choice?._tag === "Removing" ? choice.syncId : null;
        if (own === null || own === running) yield* cloud.removeTexts;
      });

      const purge = Effect.gen(function* () {
        let remove = pressedOff ? cloud.removeTexts : removeIfStillOurSync;
        pressedOff = false;
        yield* show({ _tag: "Purging" });
        for (;;) {
          const refused = yield* ownAccount.pipe(
            Effect.andThen(remove),
            Effect.as(null),
            Effect.catchTag("CloudTextRefused", (error) =>
              Effect.succeed(error),
            ),
          );
          if (refused === null) return yield* end("deleted");
          yield* show({ _tag: "PurgeFailed", problem: refused.problem });
          yield* waitAfter(refused);
          remove = removeIfStillOurSync;
        }
      });

      const logUnsaved = Effect.catch((error: DeviceStorageError) =>
        Effect.logWarning(
          "The choice to sync PDF text could not be saved",
        ).pipe(Effect.annotateLogs({ error })),
      );

      const followChoice = Effect.suspend(() => {
        if (choice === null) return Effect.void;
        return isRemoval(choice) ? purge : send;
      }).pipe(logUnsaved);

      const forgetPress = Effect.suspend(() =>
        choice?._tag === "Pressed"
          ? Effect.andThen(keep(null), show(OFF))
          : Effect.void,
      ).pipe(logUnsaved);

      yield* forkEach(reading.changes, () => Queue.offer(woken, undefined));
      yield* forkAfterGraph(
        Stream.zipLatest(
          cloud.signedInChanges,
          SubscriptionRef.changes(turns),
        ).pipe(
          Stream.tap(([signedIn]) => (signedIn ? Effect.void : forgetPress)),
          Stream.switchMap(([signedIn]) =>
            signedIn ? Stream.fromEffect(followChoice) : Stream.empty,
          ),
          Stream.runDrain,
        ),
      );

      return PdfTextSync.of({
        signedIn: cloud.signedIn,
        state: SubscriptionRef.get(state),
        changes: SubscriptionRef.changes(state),
        turnOn: keep({ _tag: "Pressed", to: "on" }).pipe(
          Effect.andThen(show({ _tag: "Waiting", for: "answer" })),
          Effect.andThen(follow),
        ),
        turnOffAndDeleteTexts: Effect.suspend(() =>
          keep(
            choice === null || choice._tag === "Pressed"
              ? { _tag: "Pressed", to: "off" }
              : {
                  _tag: "Removing",
                  account: choice.account,
                  syncId: choice._tag === "Starting" ? null : choice.syncId,
                },
          ),
        ).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              pressedOff = true;
              return show({ _tag: "Purging" });
            }),
          ),
          Effect.andThen(follow),
        ),
      });
    }).pipe(withLogCategory("pdf-text")),
  );

export const layerPdfTextSync = Layer.unwrap(
  Effect.map(CloudPdfTexts, (cloud) =>
    Option.match(cloud, {
      onNone: () => layerNoSync,
      onSome: (calls) => layerSyncWith(calls),
    }),
  ),
);
