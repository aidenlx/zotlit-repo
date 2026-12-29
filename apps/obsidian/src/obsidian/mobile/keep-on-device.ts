import type { Duration } from "effect";
import {
  Cause,
  Clock,
  Context,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Predicate,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import type { Menu } from "obsidian";
import { addIcon } from "obsidian";

import type { AttachmentFile } from "@zotlit/db";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { MENU_SECTION } from "@zotlit/plugin-kernel/menu-section.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  AttachmentRef,
  FileSyncSourceId,
  SourceNeed,
  SourceReason,
} from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import type {
  DownloadEvent,
  FileDownload,
  KeepOptions,
  KeepStop,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import {
  fillFile,
  itemKeep,
  writeWholeFile,
  KEEP_OPTIONS,
  QUEUED,
  rangesToKeep,
  READ_STOP,
  storedPresence,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { isPdfAttachment } from "@zotlit/plugin-services/core/attachment-resolver/pdf-attachment.ts";
import { FileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { AttachmentSpace } from "@zotlit/plugin-services/obsidian/attachment-file/space.ts";
import type { FileMenuSegment } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import type { SourceReadFailed } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { matchesLibrary } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import type {
  Holding,
  StoreFailed,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import {
  AttachmentStore,
  isOutOfSpace,
  presentBytes,
  presenceOf,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import {
  readsReadable,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { Held, ItemCommand, ItemEvent, ItemFiles } from "./item-files.ts";
import {
  CLOUD,
  isKept,
  itemLook,
  KEPT,
  KEPT_ICON,
  FILLED_CIRCLE_CHECK_SVG,
  percentOf,
  stepItem,
  UNREAD,
} from "./item-files.ts";
import { isStandalone } from "./open-attachment.ts";
import type { StopActions } from "./stop-notice.ts";
import { stopNotice } from "./stop-notice.ts";

export interface KeepOnDeviceShape {
  watch(itemKey: string): Effect.Effect<ItemFiles>;
  send(itemKey: string, command: ItemCommand): Effect.Effect<void>;
  readonly fill: Effect.Effect<void>;
  readonly changes: Stream.Stream<void>;
}

export class KeepOnDevice extends Context.Service<
  KeepOnDevice,
  Option.Option<KeepOnDeviceShape>
>()("zotlit/attachment-file/KeepOnDevice") {}

const STORED_FILE_LINK_MODES = new Set([0, 1]);

class KeepStopped extends Schema.TaggedError<
  KeepStopped,
  { readonly brand: unique symbol }
>()("KeepStopped", {
  reason: Schema.declare((input: unknown): input is KeepStop =>
    Predicate.isString(input),
  ),
}) {}

const stopWith = (reason: KeepStop) =>
  Effect.fail(KeepStopped.make({ reason }));

const storeStop = (failure: StoreFailed) =>
  Effect.logWarning(
    "The attachment store failed, so Keep on this device stopped",
  ).pipe(
    Effect.annotateLogs({ error: failure }),
    Effect.andThen(
      stopWith(isOutOfSpace(failure) ? "device-full" : "store-failed"),
    ),
  );

const NOT_IN_SOURCE_STOP: Record<FileSyncSourceId, KeepStop> = {
  "zotero-storage": "not-in-zotero-storage",
  "zotlit-cloud": "not-in-source",
  webdav: "not-on-webdav",
};

const OFFLINE_STOP: Record<FileSyncSourceId, KeepStop> = {
  "zotero-storage": "zotero-storage-offline",
  "zotlit-cloud": "offline",
  webdav: "webdav-offline",
};

export function keepStopOf(
  source: FileSyncSourceId,
  reason: SourceNeed | SourceReason,
): KeepStop {
  switch (reason.kind) {
    case "not-in-source":
      return NOT_IN_SOURCE_STOP[source];
    case "offline":
      return OFFLINE_STOP[source];
    case "no-range":
      return "no-range";
    case "over-size-limit":
      if (reason.size === null) return "size-unknown";
      return reason.limit > WHOLE_FILE_LIMIT
        ? "over-file-limit"
        : "over-size-limit";
    default:
      return reason.kind;
  }
}

function wholeStop(
  source: FileSyncSourceId,
  reason: SourceReadFailed["reason"],
): KeepStop {
  switch (reason) {
    case "offline":
      return keepStopOf(source, { kind: "offline" });
    case "stalled":
      return "stalled";
    case "gone":
      return keepStopOf(source, { kind: "not-in-source" });
    case "changed":
      return "file-changed";
    case "unreadable":
      return "unreadable-zip";
    case "refused":
      return source === "webdav" ? "webdav-refused" : "failed";
    case "failed":
      return "failed";
  }
}

function outcomeNotice(
  state: ItemFiles,
  files: number,
  actions: StopActions,
): NoticeContent | null {
  switch (state.kind) {
    case "kept":
      return {
        title:
          files === 0
            ? m.keep_notice_no_pdf()
            : m.keep_notice_done({ count: files }),
      };
    case "downloaded":
      return { title: m.keep_notice_done({ count: files }) };
    case "cloud":
      return files === 0 ? { title: m.keep_notice_download_no_pdf() } : null;
    case "stopped":
      return stopNotice(state.reason, actions);
    default:
      return null;
  }
}

interface ItemMenu {
  readonly keep: KeepOnDeviceShape;
  readonly run: (effect: Effect.Effect<void>) => void;
  readonly section: string;
}

export const addItemEntries = Effect.fnUntraced(function* (
  menu: Menu,
  itemKey: string,
  { keep, run, section }: ItemMenu,
) {
  const parsed = parseIndexedKey(itemKey);
  if (parsed === null) return;
  const key = formatIndexedKey(parsed.key, parsed.groupID);
  const state = yield* keep.watch(key);
  for (const entry of itemLook(state).menu)
    menu.addItem((item) => {
      item
        .setSection(section)
        .setTitle(entry.title)
        .setIcon(entry.icon)
        .onClick(() => run(keep.send(key, entry.command)));
      if (entry.checked !== null) item.setChecked(entry.checked);
    });
});

export function keepFileMenu(
  keep: Option.Option<KeepOnDeviceShape>,
  bridge: Pick<EffectBridge, "runSync" | "runAndForget">,
): FileMenuSegment {
  return (menu, { itemKey }) => {
    if (Option.isSome(keep) && itemKey !== null)
      bridge.runSync(
        addItemEntries(menu, itemKey, {
          keep: keep.value,
          run: (effect) => bridge.runAndForget(effect),
          section: MENU_SECTION.info,
        }),
      );
  };
}

const isFilled = (state: ItemFiles) =>
  isKept(state) || state.kind === "stopped";

type Items = ReadonlyMap<string, ItemFiles> | null;

const fillTriggers = (reads: ZoteroReads["Service"], quiet: Duration.Input) =>
  Stream.mergeAll(
    [
      Stream.succeed(undefined),
      changed(reads),
      reads.changes.pipe(
        Stream.map((state) => readsReadable(state)),
        Stream.changes,
        Stream.filter((readable) => readable),
      ),
      Stream.fromEventListener(window, "online"),
    ],
    { concurrency: "unbounded" },
  ).pipe(Stream.debounce(quiet));

export interface KeepOnDeviceOptions extends KeepOptions {
  readonly quiet: Duration.Input;
}

export const layerKeepOnDevice = (
  options: KeepOnDeviceOptions = { ...KEEP_OPTIONS, quiet: "1 second" },
) =>
  Layer.effect(
    KeepOnDevice,
    Effect.gen(function* () {
      const fileSync = yield* FileSync;
      if (fileSync.offered.length === 0) return KeepOnDevice.of(Option.none());
      const notifier = yield* Notifier;
      const reads = yield* ZoteroReads;
      const entry = yield* AccountEntry;
      const store = yield* AttachmentStore;
      const space = yield* AttachmentSpace;
      const bridge = yield* scopedBridge;
      const workspace = yield* Workspace;
      const scope = yield* Effect.scope;
      const fibers = yield* FiberMap.make<string>();
      const oneFile = yield* Semaphore.make(1);
      const commands = yield* Semaphore.make(1);
      const reading = yield* Semaphore.make(1);
      addIcon(KEPT_ICON, FILLED_CIRCLE_CHECK_SVG);
      const items = yield* SubscriptionRef.make<Items>(null);
      const restore = Effect.gen(function* () {
        if ((yield* SubscriptionRef.get(items)) !== null) return;
        const saved = yield* store.keptItems;
        yield* SubscriptionRef.set(
          items,
          new Map(saved.map((key) => [key, KEPT])),
        );
      });
      const restoreForFill = commands
        .withPermits(1)(restore)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not read the kept items").pipe(
              Effect.annotateLogs({ error }),
            ),
          ),
        );
      yield* Effect.forkScoped(restoreForFill, { startImmediately: true });
      let holdings: ReadonlyMap<string, readonly Holding[]> = new Map();
      const pdfLists = new Map<string, readonly string[]>();
      const learning = new Set<string>();

      const actions: StopActions = {
        signIn: () => {
          if (Option.isSome(entry))
            bridge.runAndForget(entry.value.activate(activeDocument.body));
        },
        open: (url) => {
          window.open(url);
        },
      };

      const heldNow = (itemKey: string): Held => {
        const parsed = parseIndexedKey(itemKey);
        const rows = parsed === null ? undefined : holdings.get(parsed.key);
        if (rows === undefined) return "none";
        const pdfs = pdfLists.get(itemKey);
        return pdfs !== undefined &&
          pdfs.length > 0 &&
          pdfs.every((key) =>
            rows.some((row) => row.attachmentKey === key && row.whole),
          )
          ? "whole"
          : "partial";
      };

      const stateIn = (current: Items, itemKey: string): ItemFiles =>
        current === null
          ? UNREAD
          : (current.get(itemKey) ??
            stepItem(CLOUD, { kind: "held", held: heldNow(itemKey) }));

      const transition =
        (itemKey: string, event: ItemEvent) => (current: Items) => {
          const before = stateIn(current, itemKey);
          const after = stepItem(before, event);
          return [
            [before, after] as const,
            current === null || after === current.get(itemKey)
              ? Option.none()
              : Option.some(new Map(current).set(itemKey, after)),
          ] as const;
        };

      const step = (itemKey: string, event: ItemEvent) =>
        SubscriptionRef.modifySome(items, transition(itemKey, event));

      const applyCommand = (itemKey: string, command: ItemCommand) =>
        SubscriptionRef.modifySomeEffect(items, (current) => {
          const change = transition(itemKey, { kind: command })(current);
          const [before, after] = change[0];
          return isKept(before) === isKept(after)
            ? Effect.succeed(change)
            : Effect.as(store.setKept(itemKey, isKept(after)), change);
        }).pipe(Effect.uninterruptible);

      const pdfsOf = Effect.fnUntraced(function* (itemKey: string) {
        const items = yield* reads.reads.ItemsByIndexedKeys({
          indexedKeys: [itemKey],
        });
        const item = items.get(itemKey);
        const attachments =
          item === undefined
            ? (yield* reads.reads.AttachmentSources({
                attachmentKeys: [itemKey],
                username: null,
              })).attachments.filter((found) => isStandalone(found))
            : yield* reads.reads.AttachmentsAt({ itemID: item.itemID });
        return attachments
          .filter(
            ({ linkMode, contentType, path }) =>
              linkMode !== null &&
              STORED_FILE_LINK_MODES.has(linkMode) &&
              isPdfAttachment(contentType, path ?? ""),
          )
          .map(({ key }) => key);
      });

      const pdfsUnknown = (itemKey: string) => {
        const parsed = parseIndexedKey(itemKey);
        return (
          parsed !== null && holdings.has(parsed.key) && !pdfLists.has(itemKey)
        );
      };

      const learnHeld = (itemKey: string) =>
        Effect.gen(function* () {
          if (pdfsUnknown(itemKey)) {
            const pdfs = yield* pdfsOf(itemKey).pipe(
              Effect.orElseSucceed(() => null),
            );
            if (pdfs !== null) pdfLists.set(itemKey, pdfs);
          }
          yield* step(itemKey, { kind: "held", held: heldNow(itemKey) });
        });

      const refreshHeld = reading.withPermits(1)(
        Effect.gen(function* () {
          const rows = yield* store.holdings.pipe(
            Effect.catch((error) =>
              Effect.as(
                Effect.logWarning(
                  "What the attachment store holds was not read",
                ).pipe(Effect.annotateLogs({ error })),
                null,
              ),
            ),
          );
          if (rows !== null)
            holdings = Map.groupBy(rows, ({ itemKey }) => itemKey);
          const known = yield* SubscriptionRef.get(items);
          yield* Effect.forEach(known?.keys() ?? [], (key) => learnHeld(key), {
            concurrency: 1,
            discard: true,
          });
        }),
      );

      const notTheFile = new Map<string, AttachmentFile>();

      const namedFile = (attachment: AttachmentRef) =>
        reads.reads
          .AttachmentFile({
            attachmentKey: formatIndexedKey(attachment.key, attachment.groupID),
          })
          .pipe(Effect.orElseSucceed(() => null));

      const unlessNotTheFile = (
        attachment: AttachmentRef,
        download: Effect.Effect<void, KeepStopped>,
      ) =>
        Effect.gen(function* () {
          const indexedKey = formatIndexedKey(
            attachment.key,
            attachment.groupID,
          );
          const named = yield* namedFile(attachment);
          const failed = notTheFile.get(indexedKey);
          if (
            named !== null &&
            failed?.md5 === named.md5 &&
            failed.mtime === named.mtime
          )
            return yield* stopWith("file-changed");
          yield* download.pipe(
            Effect.tapError(({ reason }) =>
              reason === "file-changed" && named !== null
                ? Effect.sync(() => notTheFile.set(indexedKey, named))
                : Effect.void,
            ),
          );
        });

      const fetchFile = Effect.fnUntraced(function* (
        attachment: AttachmentRef,
        itemKey: string,
        report: (event: DownloadEvent) => Effect.Effect<void>,
      ): Effect.fn.Return<
        { readonly download: Effect.Effect<void, KeepStopped> },
        KeepStopped | StoreFailed
      > {
        const attachmentKey = attachment.key;
        const resolution = yield* fileSync.resolve(
          attachment.groupID === null ? "my-library" : "group",
        );
        if (resolution.kind !== "source") return yield* stopWith("failed");
        const { source } = resolution;
        const need = yield* source.need;
        if (need !== null) return yield* stopWith(keepStopOf(source.id, need));
        const located = Effect.gen(function* () {
          const answer = yield* source
            .locate(attachment)
            .pipe(
              Effect.mapError(() => KeepStopped.make({ reason: "failed" })),
            );
          if (answer.kind === "unavailable")
            return yield* stopWith(keepStopOf(source.id, answer.reason));
          const file = answer.source;
          const owner = { attachmentKey, itemKey, name: answer.name };
          const stored = yield* storedPresence(store, file, owner);
          const named = yield* namedFile(attachment);
          const current = matchesLibrary(file, named);
          const presence = current ? stored : presenceOf([]);
          yield* report({
            kind: "start",
            done: presentBytes(presence),
            total: file.size,
          });
          if (file.kind === "whole") {
            const download = Effect.gen(function* () {
              const whole = yield* writeWholeFile(
                { store, source: file, owner, reuse: current },
                (written) => report({ kind: "progress", done: written }),
              ).pipe(
                Effect.catchTag("SourceReadFailed", (error) =>
                  stopWith(wholeStop(source.id, error.reason)),
                ),
              );
              if (rangesToKeep(whole, file.size).length > 0)
                return yield* stopWith("store-failed");
              yield* report({ kind: "finish" });
            }).pipe(
              Effect.catchTag("StoreFailed", (failure) => storeStop(failure)),
            );
            return { download };
          }
          const download = fillFile(
            { store, file, owner, presence, network: Effect.succeed(file) },
            report,
            options,
          ).pipe(
            Effect.catchTags({
              SourceReadFailed: (error) => stopWith(READ_STOP[error.reason]),
              StoreFailed: (failure) => storeStop(failure),
            }),
          );
          return { download };
        });
        if (source.shape === "ranged") return yield* located;
        const download = Effect.flatMap(located, (next) => next.download).pipe(
          Effect.catchTag("StoreFailed", (failure) => storeStop(failure)),
        );
        return { download: unlessNotTheFile(attachment, download) };
      });

      const checkFile = Effect.fnUntraced(
        function* (
          attachment: AttachmentRef,
          itemKey: string,
        ): Effect.fn.Return<FileDownload, StoreFailed> {
          const attachmentKey = attachment.key;
          const stored = yield* store.find(attachmentKey);
          if (Option.isNone(stored)) return QUEUED;
          const { file, owner } = stored.value;
          const named = yield* namedFile(attachment);
          const presence = yield* storedPresence(store, file, {
            ...owner,
            itemKey,
          });
          const whole = rangesToKeep(presence, file.size).length === 0;
          const current = matchesLibrary(file, named);
          yield* Effect.logInfo(
            "A keep compared the stored file with the file that the online library names",
          ).pipe(
            Effect.annotateLogs({
              itemKey,
              attachmentKey,
              storedMd5: file.md5,
              replicaMd5: named?.md5 ?? null,
              path: whole && current ? "stored" : "locate",
            }),
          );
          return whole && current
            ? { state: "done", total: file.size }
            : QUEUED;
        },
        Effect.catchTag("StoreFailed", (failure) => storeStop(failure)),
        Effect.catchTag("KeepStopped", ({ reason }) =>
          Effect.succeed<FileDownload>({ state: "failed", reason, total: 0 }),
        ),
      );

      const fillItem = (itemKey: string, onStep: Effect.Effect<void>) =>
        Effect.gen(function* () {
          const pdfs = yield* pdfsOf(itemKey).pipe(
            Effect.catch((error) =>
              Effect.as(
                Effect.logWarning("The PDFs of an item were not read").pipe(
                  Effect.annotateLogs({ error }),
                ),
                null,
              ),
            ),
          );
          if (pdfs !== null) pdfLists.set(itemKey, pdfs);
          const stepped = (event: ItemEvent) =>
            step(itemKey, event).pipe(
              Effect.tap(([before, after]) =>
                after === before ? Effect.void : onStep,
              ),
            );
          const reportOf = (key: string) => (event: DownloadEvent) =>
            Effect.asVoid(stepped({ kind: "file", key, event }));
          const item = parseIndexedKey(itemKey);
          const groupID = item?.groupID ?? null;
          const ownerKey = item?.key ?? itemKey;
          const checked = new Map<string, FileDownload>();
          for (const key of pdfs ?? []) {
            const file = yield* checkFile({ key, groupID }, ownerKey);
            checked.set(key, file);
          }
          const [, found] = yield* stepped({
            kind: "checked",
            files: pdfs === null ? null : checked,
          });
          if (found.kind !== "downloading") return checked.size;
          const sized: [string, Effect.Effect<void, KeepStopped>][] = [];
          for (const [key, file] of found.files) {
            if (file.state !== "queued") continue;
            const next = yield* fetchFile(
              { key, groupID },
              ownerKey,
              reportOf(key),
            ).pipe(
              Effect.catchTag("StoreFailed", (failure) => storeStop(failure)),
              Effect.catchTag("KeepStopped", ({ reason }) =>
                Effect.as(reportOf(key)({ kind: "fail", reason }), null),
              ),
            );
            if (next !== null) sized.push([key, next.download]);
          }
          for (const [key, download] of sized)
            yield* oneFile
              .withPermits(1)(download)
              .pipe(
                Effect.catchTag("KeepStopped", ({ reason }) =>
                  reportOf(key)({ kind: "fail", reason }),
                ),
              );
          return checked.size;
        }).pipe(Effect.ensuring(refreshHeld), Effect.annotateLogs({ itemKey }));

      const stateNow = (itemKey: string) =>
        Effect.map(SubscriptionRef.get(items), (current) =>
          stateIn(current, itemKey),
        );

      const withNotice = (itemKey: string) =>
        Effect.gen(function* () {
          const progress = (state: ItemFiles): NoticeContent => {
            const download =
              state.kind === "downloading"
                ? itemKeep(state.files.values())
                : null;
            return {
              title: m.keep_notice_downloading(),
              progress:
                download?.state === "running" && percentOf(download) !== null
                  ? { value: download.done, max: download.total }
                  : state.kind === "kept" || state.kind === "downloaded"
                    ? { value: 1, max: 1 }
                    : "indeterminate",
              actions: [
                {
                  label: m.modal_cancel(),
                  run: () => bridge.runAndForget(send(itemKey, "stop")),
                },
              ],
            };
          };
          const startedAt = yield* Clock.currentTimeMillis;
          let loggedAt = startedAt;
          yield* Effect.logInfo("A download of a paper started").pipe(
            Effect.annotateLogs({ itemKey, ms: 0 }),
          );
          const first = yield* stateNow(itemKey);
          const notice = yield* notifier.show(progress(first), {
            duration: 0,
          });
          const files = yield* fillItem(
            itemKey,
            Effect.gen(function* () {
              const state = yield* stateNow(itemKey);
              yield* notice.setMessage(progress(state));
              const now = yield* Clock.currentTimeMillis;
              if (state.kind !== "downloading" || now - loggedAt < 1000) return;
              loggedAt = now;
              yield* Effect.logInfo("A download of a paper runs").pipe(
                Effect.annotateLogs({
                  itemKey,
                  ...itemKeep(state.files.values()),
                  ms: now - startedAt,
                }),
              );
            }),
          ).pipe(
            Effect.ensuring(notice.hide),
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                yield* Effect.logInfo("A download of a paper ended").pipe(
                  Effect.annotateLogs({
                    itemKey,
                    state:
                      Exit.isFailure(exit) &&
                      Cause.hasInterruptsOnly(exit.cause)
                        ? "cancelled"
                        : (yield* stateNow(itemKey)).kind,
                    ms: (yield* Clock.currentTimeMillis) - startedAt,
                  }),
                );
              }),
            ),
          );
          const last = yield* stateNow(itemKey);
          const outcome = outcomeNotice(last, files, actions);
          if (outcome !== null) yield* notifier.show(outcome);
        });

      const removeFiles = (itemKey: string) =>
        Effect.gen(function* () {
          const parsed = parseIndexedKey(itemKey);
          if (parsed === null || Option.isNone(space)) return;
          const removed = yield* space.value.remove(parsed.key).pipe(
            Effect.as(true),
            Effect.catch((error) =>
              Effect.logWarning("The files of an item were not removed").pipe(
                Effect.annotateLogs({ error }),
                Effect.andThen(notifier.show(m.keep_notice_remove_failed())),
                Effect.as(false),
              ),
            ),
          );
          yield* refreshHeld;
          if (removed && heldNow(itemKey) !== "none")
            yield* notifier.show(m.keep_notice_remove_open());
        });

      const send = Effect.fn("KeepOnDevice.send")(function* (
        itemKey: string,
        command: ItemCommand,
      ) {
        yield* commands.withPermits(1)(
          Effect.gen(function* () {
            yield* restore;
            const [before, after] = yield* applyCommand(itemKey, command);
            if (before.kind !== "downloading" && after.kind === "downloading")
              yield* FiberMap.run(fibers, itemKey, withNotice(itemKey));
            if (command !== "stop" && command !== "remove") return;
            yield* FiberMap.remove(fibers, itemKey);
            if (command === "remove") yield* removeFiles(itemKey);
            else if (before.kind === "downloading" && before.kept)
              yield* notifier.show(m.keep_notice_cancelled());
          }).pipe(
            Effect.catchTag("StoreFailed", (failure) =>
              Effect.gen(function* () {
                yield* Effect.logWarning(
                  "Could not change the kept items",
                ).pipe(Effect.annotateLogs({ failure }));
                yield* notifier.show(
                  stopNotice(
                    isOutOfSpace(failure) ? "device-full" : "store-failed",
                    actions,
                  ),
                );
              }),
            ),
          ),
        );
        if (command === "unkeep") yield* refreshHeld;
      });

      const fill = Effect.gen(function* () {
        if ((yield* SubscriptionRef.get(items)) === null) yield* restoreForFill;
        const current = yield* SubscriptionRef.get(items);
        const waiting = Array.from(current ?? []).flatMap(([itemKey, state]) =>
          isFilled(state) ? [itemKey] : [],
        );
        yield* Effect.forEach(
          waiting,
          (itemKey) =>
            commands
              .withPermits(1)(
                Effect.gen(function* () {
                  const state = yield* stateNow(itemKey);
                  if (state.kind === "downloading")
                    return yield* FiberMap.get(fibers, itemKey);
                  if (!isFilled(state)) return Option.none();
                  const fiber = yield* FiberMap.run(
                    fibers,
                    itemKey,
                    fillItem(itemKey, Effect.void),
                  );
                  return Option.some(fiber);
                }),
              )
              .pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.void,
                    onSome: (fiber) => Effect.asVoid(Fiber.await(fiber)),
                  }),
                ),
              ),
          { concurrency: 1, discard: true },
        );
      }).pipe(Effect.withSpan("KeepOnDevice.fill"));

      yield* Effect.forkScoped(
        Stream.runForEach(fillTriggers(reads, options.quiet), () => fill),
      );
      yield* Effect.forkScoped(
        Stream.runForEach(
          Stream.merge(
            Option.match(space, {
              onNone: () => Stream.succeed(undefined),
              onSome: ({ changes }) => changes,
            }),
            changed(reads).pipe(
              Stream.tap(() => Effect.sync(() => pdfLists.clear())),
            ),
          ),
          () => refreshHeld,
        ),
      );

      const watch = Effect.fn("KeepOnDevice.watch")(function* (
        itemKey: string,
      ) {
        const current = yield* SubscriptionRef.get(items);
        const state = stateIn(current, itemKey);
        if (current === null || current.has(itemKey)) return state;
        // The synchronous file menu cannot wait for an inventory commit.
        yield* Effect.forkIn(
          step(itemKey, { kind: "held", held: heldNow(itemKey) }),
          scope,
          { startImmediately: true },
        );
        if (pdfsUnknown(itemKey) && !learning.has(itemKey)) {
          learning.add(itemKey);
          yield* Effect.forkIn(
            learnHeld(itemKey).pipe(
              Effect.ensuring(Effect.sync(() => learning.delete(itemKey))),
            ),
            scope,
          );
        }
        return state;
      });

      const shape: KeepOnDeviceShape = {
        watch,
        send,
        fill,
        changes: SubscriptionRef.changes(items).pipe(Stream.as(undefined)),
      };

      yield* workspace.onZotLitMenu(
        "zotlit:item-menu",
        (menu, { indexedKey, isWithoutFile }) =>
          isWithoutFile
            ? Effect.void
            : addItemEntries(menu, indexedKey, {
                keep: shape,
                run: (effect) => bridge.runAndForget(effect),
                section: MENU_SECTION.open,
              }),
      );

      return KeepOnDevice.of(Option.some(shape));
    }).pipe(withLogCategory("keep-on-device")),
  );
