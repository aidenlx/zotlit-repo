import type {
  FailureReason,
  GivenPaper,
  PaperlessFile,
  Run,
  Screen,
  UndoRefusal,
  Way,
  WayBlocks,
} from "#core/paper-details/model.ts";
import type { ReaderSession } from "#core/reader-session/session.ts";
import {
  Context,
  Effect,
  Layer,
  Option,
  Result,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";

import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { titleOf } from "@zotlit/plugin-kernel/item-summary.ts";
import type { CompanionNoAnswer } from "@zotlit/plugin-services/core/zotero-files/companion-no-answer.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { ZoteroPaperDetails } from "@zotlit/plugin-services/obsidian/zotero-files/paper-details.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { PaperLinks } from "@zotlit/plugin-services/obsidian/zotero-writes/paper-links.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { wayBlocks } from "./blocks.ts";

import {
  GivenPaper as GivenPaperSchema,
  recognizedPaper,
  screenOf,
  titleOfFile,
} from "#core/paper-details/model.ts";

const STORAGE_KEY = "zotlit-given-papers";
const REFRESH_WITHIN = "1 minute";

type Runs = ReadonlyMap<string, Run>;

const LIBRARY_IS_BEHIND: ReadonlySet<FailureReason | UndoRefusal> = new Set([
  "error",
  "timed-out",
  "has-parent",
  "changed",
  "changed-or-expired",
  "paper-missing",
]);

const UNDO_IS_OVER: ReadonlySet<UndoRefusal> = new Set([
  "has-parent",
  "changed",
  "changed-or-expired",
  "paper-missing",
]);

const isUndoOver = ({ given, undo }: Extract<Run, { _tag: "Given" }>) =>
  given.undo === null ||
  (typeof undo === "object" && UNDO_IS_OVER.has(undo.refused));

export class PaperDetails extends Context.Service<
  PaperDetails,
  {
    readonly writesOnline: boolean;
    readonly screen: (attachmentKey: string) => Stream.Stream<Screen>;
    readonly hasResult: (attachmentKey: string) => Effect.Effect<boolean>;
    /**
     * The open files that have a paper in the library, though their session
     * names none: a PDF that the phone loads.
     */
    readonly openWithPaper: (
      sessions: Stream.Stream<
        ReadonlyMap<unknown, Pick<ReaderSession, "target">>
      >,
    ) => Stream.Stream<ReadonlySet<string>>;
    /** Drops the last result when the file has left its paper since. */
    readonly open: (attachmentKey: string) => Effect.Effect<void>;
    readonly recheckZotero: Effect.Effect<void>;
    readonly submit: (attachmentKey: string, way: Way) => Effect.Effect<void>;
    readonly undo: (attachmentKey: string) => Effect.Effect<void>;
    readonly close: (attachmentKey: string) => Effect.Effect<void>;
  }
>()("zotlit/paper-details/PaperDetails") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    PaperDetails: PaperDetails;
  }
}

const logged = withLogCategory("paper-details");

const decodeGiven = Schema.decodeUnknownOption(Schema.Array(GivenPaperSchema));

const readyOf = (given: GivenPaper): Run => ({
  _tag: "Given",
  given,
  undo: "ready",
});

const answered = <A>(ask: Effect.Effect<A, CompanionNoAnswer>) =>
  Effect.result(Effect.mapError(ask, ({ reason }) => reason));

export const layerPaperDetails = Layer.effect(
  PaperDetails,
  Effect.gen(function* () {
    const storage = yield* DeviceStorage;
    const zoteroReads = yield* ZoteroReads;
    const source = yield* LibrarySource;
    const pref = yield* ZoteroPref;
    const api = yield* ZoteroLocalApi;
    const links = yield* PaperLinks;
    const inZotero = yield* ZoteroPaperDetails;
    const writesOnline = Option.isNone(inZotero);

    const saved = yield* storage.load(STORAGE_KEY).pipe(
      Effect.map((value) => Option.getOrElse(decodeGiven(value), () => [])),
      Effect.orElseSucceed((): readonly GivenPaper[] => []),
    );
    const runs = yield* SubscriptionRef.make<Runs>(
      new Map(saved.map((given) => [given.attachmentKey, readyOf(given)])),
    );

    const refreshing = new Set<string>();

    const runOf = (attachmentKey: string) =>
      Effect.map(
        SubscriptionRef.get(runs),
        (all) => all.get(attachmentKey) ?? null,
      );
    const save = Effect.flatMap(SubscriptionRef.get(runs), (all) =>
      storage.save(
        STORAGE_KEY,
        [...all.values()].flatMap((run) =>
          run._tag === "Given" ? [run.given] : [],
        ),
      ),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not keep what the undo needs").pipe(
          Effect.annotateLogs({ error }),
        ),
      ),
    );
    const put = (attachmentKey: string, run: Run | null) =>
      SubscriptionRef.update(runs, (all) => {
        const next = new Map(all);
        if (run === null) next.delete(attachmentKey);
        else next.set(attachmentKey, run);
        return next;
      });

    const refreshLibrary = Effect.gen(function* () {
      if (source.active === "web-api") yield* source.syncNow;
      else yield* zoteroReads.refresh;
    }).pipe(
      Effect.timeout(REFRESH_WITHIN),
      Effect.catch((error) =>
        Effect.logWarning("The library did not refresh after a change").pipe(
          Effect.annotateLogs({ error }),
        ),
      ),
    );

    const fileOf = Effect.fnUntraced(
      function* (attachmentKey: string) {
        const snapshot = yield* zoteroReads.snapshot;
        const { attachments, parentItems } = yield* snapshot.AttachmentSources({
          attachmentKeys: [attachmentKey],
          username: null,
        });
        const [attachment] = attachments;
        if (!attachment) return null;
        const { itemID, libraryID, groupID, path, parentItemID } = attachment;
        const refs = yield* Stream.runCollect(
          snapshot.DisplayRefs({ itemIDs: [itemID] }),
        );
        const title = refs.flat()[0]?.ref?.title ?? null;
        const paper = parentItems.find((item) => item.itemID === parentItemID);
        return {
          attachmentKey,
          libraryID,
          groupID,
          title: titleOfFile(title, path),
          paper: paper
            ? { key: paper.indexedKey, title: titleOf(paper.fields) ?? "" }
            : null,
        } satisfies PaperlessFile;
      },
      Effect.scoped,
      Effect.catch((error) =>
        Effect.logWarning("Could not read the file").pipe(
          Effect.annotateLogs({ error }),
          Effect.as(null),
        ),
      ),
    );

    const keysWithPaper = Effect.fnUntraced(
      function* (attachmentKeys: readonly string[]) {
        if (attachmentKeys.length === 0) return new Set<string>();
        const { attachments, parentItems } =
          yield* zoteroReads.reads.AttachmentSources({
            attachmentKeys,
            username: null,
          });
        const papers = new Set(parentItems.map(({ itemID }) => itemID));
        return new Set(
          attachments
            .filter(({ parentItemID }) => papers.has(parentItemID ?? -1))
            .map(({ key, groupID }) => formatIndexedKey(key, groupID)),
        );
      },
      Effect.catch((error) =>
        Effect.logWarning("Could not read which files have a paper").pipe(
          Effect.annotateLogs({ error }),
          Effect.as(new Set<string>()),
        ),
      ),
    );

    const blocksFor = Effect.fnUntraced(function* (
      attachmentKey: string,
      groupID: number | null,
    ): Effect.fn.Return<WayBlocks> {
      const state = yield* api.state;
      const { libraryReadOnly } = yield* api.writeStateFor(attachmentKey);
      return wayBlocks(
        writesOnline
          ? { kind: "online", access: yield* source.access, groupID }
          : { kind: "local", state, isReadOnly: libraryReadOnly },
        writesOnline
          ? null
          : { state, hasCompanion: yield* pref.companionInstalled },
      );
    });

    const recheckZotero = writesOnline ? Effect.void : api.probe;

    const again = Stream.mergeAll(
      [
        Stream.succeed(undefined),
        changed(zoteroReads),
        api.changes,
        api.capabilityChanges,
        Stream.as(source.accessChanges, undefined),
      ],
      { concurrency: "unbounded" },
    );

    const give = Effect.fnUntraced(function* (attachmentKey: string, way: Way) {
      if (way.name === "recognize" || way.name === "identifier") {
        if (Option.isNone(inZotero)) return Result.fail("unreachable" as const);
        const asked = yield* answered(
          inZotero.value.complete(
            attachmentKey,
            way.name === "recognize"
              ? { source: "file" }
              : { source: "identifier", text: way.text },
          ),
        );
        return Result.flatMap(asked, (answer) =>
          answer.status === "done"
            ? Result.succeed(
                recognizedPaper({ attachmentKey, way: way.name, answer }),
              )
            : Result.fail(answer.reason),
        );
      }
      const linked = yield* way.name === "existing"
        ? links.attach(attachmentKey, way.paperKey)
        : links.attachToNew(attachmentKey, way.title);
      if (linked._tag === "Failed") return Result.fail(linked.reason);
      return Result.succeed<GivenPaper>({
        attachmentKey,
        way: way.name,
        paper: { key: linked.paperKey, title: linked.title, byline: "" },
        renamedTo: null,
        undo: { _tag: "Link", link: linked.link },
      });
    });

    const takeBack = Effect.fnUntraced(function* ({
      attachmentKey,
      undo,
    }: GivenPaper) {
      if (undo?._tag === "Link") {
        const undone = yield* links.undo(undo.link);
        return undone._tag === "Undone" ? null : undone.reason;
      }
      if (undo === null || Option.isNone(inZotero)) return "unreachable";
      const asked = yield* answered(inZotero.value.undo(attachmentKey));
      if (Result.isFailure(asked)) return asked.failure;
      return asked.success.status === "undone" ? null : asked.success.reason;
    });

    return PaperDetails.of({
      writesOnline,
      screen: (attachmentKey) => {
        const read = again.pipe(
          Stream.switchMap(() =>
            Stream.fromEffect(
              Effect.gen(function* () {
                const file = yield* fileOf(attachmentKey);
                const blocks = yield* blocksFor(
                  attachmentKey,
                  file?.groupID ?? null,
                );
                return { file, blocks };
              }),
            ),
          ),
        );
        return Stream.zipLatestWith(
          read,
          Stream.map(
            SubscriptionRef.changes(runs),
            (all) => all.get(attachmentKey) ?? null,
          ),
          ({ file, blocks }, run) => screenOf(file, blocks, run),
        );
      },
      hasResult: Effect.fn("PaperDetails.hasResult")((attachmentKey) =>
        Effect.map(runOf(attachmentKey), (run) => run?._tag === "Given"),
      ),
      openWithPaper: (sessions) =>
        Stream.zipLatest(
          sessions,
          Stream.merge(Stream.succeed(undefined), changed(zoteroReads)),
        ).pipe(
          Stream.switchMap(([open]) =>
            Stream.fromEffect(
              keysWithPaper(
                [...open.values()].flatMap(({ target }) =>
                  target?.itemKey === null ? [target.attachmentKey] : [],
                ),
              ),
            ),
          ),
        ),
      recheckZotero: Effect.withSpan(
        recheckZotero,
        "PaperDetails.recheckZotero",
      ),
      open: Effect.fn("PaperDetails.open")(function* (attachmentKey) {
        const now = yield* runOf(attachmentKey);
        if (now?._tag !== "Given" || refreshing.has(attachmentKey)) return;
        const file = yield* fileOf(attachmentKey);
        if (file === null || file.paper?.key === now.given.paper.key) return;
        yield* put(attachmentKey, null);
        yield* save;
      }, logged),
      submit: Effect.fn("PaperDetails.submit")(function* (attachmentKey, way) {
        const now = yield* runOf(attachmentKey);
        if (now?._tag === "Working" || now?._tag === "Given") return;
        yield* put(attachmentKey, { _tag: "Working", way: way.name });
        const given = yield* give(attachmentKey, way);
        if (Result.isSuccess(given)) {
          refreshing.add(attachmentKey);
          yield* put(attachmentKey, readyOf(given.success));
          yield* save;
          yield* refreshLibrary;
          refreshing.delete(attachmentKey);
          return;
        }
        const reason = given.failure;
        if (LIBRARY_IS_BEHIND.has(reason)) yield* refreshLibrary;
        yield* put(attachmentKey, { _tag: "Failed", way: way.name, reason });
      }, logged),
      undo: Effect.fn("PaperDetails.undo")(function* (attachmentKey) {
        const now = yield* runOf(attachmentKey);
        if (now?._tag !== "Given" || now.undo === "running") return;
        const { given } = now;
        yield* put(attachmentKey, { ...now, undo: "running" });
        const refused = yield* takeBack(given);
        if (refused === null || LIBRARY_IS_BEHIND.has(refused))
          yield* refreshLibrary;
        yield* put(
          attachmentKey,
          refused === null
            ? { _tag: "Undone", given }
            : { _tag: "Given", given, undo: { refused } },
        );
        yield* save;
      }, logged),
      close: Effect.fn("PaperDetails.close")(function* (attachmentKey) {
        const now = yield* runOf(attachmentKey);
        if (now === null || now._tag === "Working") return;
        if (
          now._tag === "Given" &&
          (now.undo === "running" || !isUndoOver(now))
        )
          return;
        yield* put(attachmentKey, null);
        yield* save;
      }, logged),
    });
  }).pipe(logged),
);
