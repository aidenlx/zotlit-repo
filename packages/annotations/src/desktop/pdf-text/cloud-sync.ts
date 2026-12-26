import type { PdfTextSyncState } from "#obsidian/pdf-text/cloud-sync.ts";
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
  PdfInCloud,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import {
  CloudPdfTexts,
  CloudTextRefused,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { forkAfterGraph } from "@zotlit/plugin-kernel/graph-built.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { PdfWithText } from "@zotlit/zotero-reads/contract/rpc.ts";

import { PdfTextSync } from "#obsidian/pdf-text/cloud-sync.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";

export const SYNC_CHOICE_KEY = "zotlit-pdf-text-sync";

const SyncChoice = Schema.Struct({
  /** Null until ZotLit Cloud starts the sync. */
  syncId: Schema.NullOr(Schema.String),
  /** The person turned the sync off, and ZotLit Cloud did not confirm the deletion. */
  removing: Schema.Boolean,
});
type SyncChoice = typeof SyncChoice.Type;
const decodeChoice = Schema.decodeUnknownOption(SyncChoice);

/** While ZotLit reads a library for the first time, each few seconds bring one more text. */
const ROUND_GAP = "30 seconds";
/** Nothing tells this computer that the copy of the library has a new PDF, or that another computer ended the sync. */
const FULL_ROUND_GAP = "30 minutes";

const RETRY_AFTER: Record<CloudTextProblem, Duration.Input> = {
  off: 0,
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

/** With one of these, a person who just turned the switch on has something to do first. */
const REFUSES_START: ReadonlySet<CloudTextProblem> = new Set([
  "no-plan",
  "no-zotero",
  "library-too-large",
]);

const waitAfter = ({ problem, retryAt }: CloudTextRefused) =>
  retryAt === undefined
    ? Effect.sleep(RETRY_AFTER[problem])
    : Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Effect.sleep(Duration.millis(Math.max(0, retryAt - now))),
      );

type SentPdf = PdfWithText & PdfInCloud;
const isSent = (pdf: PdfWithText): pdf is SentPdf => pdf.library !== null;

const nameOf = ({ library: { type, id }, key, md5 }: SentPdf) =>
  `${type} ${id} ${key} ${md5}`;

const OFF: PdfTextSyncState = { _tag: "Off", because: null };

const layerNoSync = Layer.succeed(
  PdfTextSync,
  PdfTextSync.of({
    signedIn: Effect.succeed(false),
    state: Effect.succeed(OFF),
    changes: Stream.make(OFF),
    turnOn: Effect.void,
    turnOff: Effect.void,
  }),
);

const layerSyncWith = (cloud: CloudPdfTextCalls) =>
  Layer.effect(
    PdfTextSync,
    Effect.gen(function* () {
      const { reads } = yield* ZoteroReads;
      const reading = yield* PdfTextReading;
      const storage = yield* DeviceStorage;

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
          : choice.removing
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
        // A person can delete the texts of this computer during the uploads.
        if (parts.length === 0) return "gone" as const;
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

      const startSync = Effect.gen(function* () {
        const syncId = yield* cloud.start;
        yield* keep({ syncId, removing: false });
        return syncId;
      });

      const round = Effect.gen(function* () {
        const syncId = choice?.syncId ?? (yield* startSync);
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

      const refusalOfRound = round.pipe(
        Effect.as(null),
        Effect.catch((error) =>
          error._tag === "CloudTextRefused"
            ? Effect.succeed(error)
            : Effect.logWarning("The text of the PDFs could not be sent").pipe(
                Effect.annotateLogs({ problem: error.message, error }),
                Effect.as(CloudTextRefused.make({ problem: "failed" })),
              ),
        ),
        Effect.filterOrElse(
          (refused) => refused?.problem !== "not-in-copy",
          (refused) =>
            cloud.copyLibrary.pipe(
              Effect.as(refused),
              Effect.catch((error) => Effect.succeed(error)),
            ),
        ),
      );

      const nextRound = Effect.gen(function* () {
        yield* Effect.sleep(ROUND_GAP);
        const changed = yield* Effect.timeoutOption(
          Queue.take(woken),
          FULL_ROUND_GAP,
        );
        if (Option.isSome(changed)) return;
        inCloud.clear();
        const now = yield* SubscriptionRef.get(state);
        if (now._tag === "Ready" && now.notInCopy > 0)
          yield* Effect.ignore(cloud.copyLibrary);
      });

      const end = (because: CloudTextProblem | "deleted") =>
        Effect.andThen(keep(null), show({ _tag: "Off", because }));

      const send = Effect.gen(function* () {
        inCloud.clear();
        yield* show({ _tag: "Waiting", for: "answer" });
        for (;;) {
          const refused = yield* refusalOfRound;
          if (refused === null) {
            yield* nextRound;
            continue;
          }
          const { problem } = refused;
          if (
            problem === "off" ||
            (choice?.syncId === null && REFUSES_START.has(problem))
          )
            return yield* end(problem);
          if (problem === "busy" || problem === "not-in-copy")
            yield* show({ _tag: "Waiting", for: "library" });
          else if (problem !== "too-many")
            yield* show({ _tag: "Failed", problem });
          yield* waitAfter(refused);
        }
      });

      /** After a restart or a sign-in, the account can be another one, or another computer can have started a new sync. */
      const removeOwn = Effect.gen(function* () {
        const running = yield* cloud.running;
        const own = choice?.syncId ?? null;
        if (own === null || own === running) yield* cloud.remove;
      });

      const purge = Effect.gen(function* () {
        let remove = pressedOff ? cloud.remove : removeOwn;
        pressedOff = false;
        yield* show({ _tag: "Purging" });
        for (;;) {
          const refused = yield* remove.pipe(
            Effect.as(null),
            Effect.catch((error) => Effect.succeed(error)),
          );
          if (refused === null) return yield* end("deleted");
          yield* show({ _tag: "PurgeFailed", problem: refused.problem });
          yield* waitAfter(refused);
          remove = removeOwn;
        }
      });

      const followChoice = Effect.suspend(() => {
        if (choice === null) return Effect.void;
        return choice.removing ? purge : send;
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "The choice to sync PDF text could not be saved",
          ).pipe(Effect.annotateLogs({ error })),
        ),
      );

      yield* forkEach(reading.changes, () => Queue.offer(woken, undefined));
      yield* forkAfterGraph(
        Stream.zipLatest(
          cloud.signedInChanges,
          SubscriptionRef.changes(turns),
        ).pipe(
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
        turnOn: keep({ syncId: null, removing: false }).pipe(
          Effect.andThen(show({ _tag: "Waiting", for: "answer" })),
          Effect.andThen(follow),
        ),
        turnOff: Effect.suspend(() =>
          keep({ syncId: choice?.syncId ?? null, removing: true }),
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
