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

import { linePricingUrl } from "@zotlit/account/core/cloud.ts";
import type { AttachmentFile } from "@zotlit/db";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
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
  ItemKeep,
  KeepOptions,
  KeepStop,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import {
  fillFile,
  itemKeep,
  writeWholeFile,
  KEEP_OPTIONS,
  KEPT_ITEMS_KEY,
  keptItemsOf,
  QUEUED,
  rangesToKeep,
  READ_STOP,
  stepDownload,
  storedPresence,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import { WEBDAV_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { isPdfAttachment } from "@zotlit/plugin-services/core/attachment-resolver/pdf-attachment.ts";
import { FileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import type { FileMenuSegment } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import type { SourceReadFailed } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import type { StoreFailed } from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import {
  AttachmentStore,
  isOutOfSpace,
  presentBytes,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import {
  readsReadable,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import { ZOTERO_KEYS_URL } from "./open-attachment.ts";

export type KeepStatus =
  | { readonly kept: false }
  | { readonly kept: true; readonly download: ItemKeep | null };

export interface KeepOnDeviceShape {
  status(itemKey: string): Effect.Effect<KeepStatus>;
  keep(itemKey: string): Effect.Effect<void>;
  release(itemKey: string): Effect.Effect<void>;
  readonly fill: Effect.Effect<void>;
  readonly changes: Stream.Stream<void>;
}

export class KeepOnDevice extends Context.Service<
  KeepOnDevice,
  Option.Option<KeepOnDeviceShape>
>()("zotlit/attachment-file/KeepOnDevice") {}

const STORED_FILE_LINK_MODES = new Set([0, 1]);

/**
 * `null` while no byte is counted: Obsidian's `requestUrl` gives an answer only
 * whole, so a download can run for long with nothing known about its bytes.
 */
export const percentOf = (download: ItemKeep) =>
  download.state === "running" && download.done > 0
    ? Math.floor((download.done / download.total) * 100)
    : null;

export const stopDownloadLabel = (percent: number | null) =>
  percent === null ? m.keep_menu_stop_running() : m.keep_menu_stop({ percent });

export interface StopActions {
  readonly signIn: () => void;
  readonly open: (url: string) => void;
}

export function stopNotice(
  reason: KeepStop,
  actions: StopActions,
): NoticeContent {
  switch (reason) {
    case "signed-out":
      return {
        title: m.keep_stop_signed_out(),
        actions: [
          { label: m.settings_account_sign_in_action(), run: actions.signIn },
        ],
      };
    case "plan-required":
      return {
        title: m.keep_stop_plan_required(),
        actions: [
          {
            label: m.notice_open_mobile_plans_action(),
            run: () => actions.open(linePricingUrl()),
          },
        ],
      };
    case "offline":
      return { title: m.keep_stop_offline() };
    case "stalled":
      return { title: m.keep_stop_stalled() };
    case "zotero-storage-offline":
      return { title: m.keep_stop_zotero_storage_offline() };
    case "not-in-source":
      return { title: m.keep_stop_not_in_cloud() };
    case "not-in-zotero-storage":
      return { title: m.keep_stop_not_in_zotero_storage() };
    case "no-api-key":
      return { title: m.keep_stop_no_api_key() };
    case "no-file-access":
      return {
        title: m.keep_stop_no_file_access(),
        actions: [
          {
            label: m.notice_open_mobile_key_settings_action(),
            run: () => actions.open(ZOTERO_KEYS_URL),
          },
        ],
      };
    case "rate-limited":
      return { title: m.keep_stop_rate_limited() };
    case "over-size-limit":
      return {
        title: m.keep_stop_over_size({
          limit: Math.round(WHOLE_FILE_LIMIT / (1024 * 1024)),
        }),
      };
    case "over-file-limit":
      return {
        title: m.keep_stop_over_file_limit({
          limit: Math.round(WEBDAV_FILE_LIMIT / 1_000_000_000),
        }),
      };
    case "size-unknown":
      return { title: m.keep_stop_size_unknown() };
    case "file-changed":
      return { title: m.keep_stop_file_changed() };
    case "webdav-setup":
      return { title: m.keep_stop_webdav_setup() };
    case "webdav-refused":
      return {
        title: m.keep_stop_webdav_refused(),
        lines: [m.notice_open_mobile_webdav_refused_address()],
      };
    case "webdav-digest":
      return { title: m.keep_stop_webdav_digest() };
    case "webdav-offline":
      return { title: m.keep_stop_webdav_offline() };
    case "not-on-webdav":
      return { title: m.keep_stop_not_on_webdav() };
    case "no-range":
      return {
        title: m.keep_stop_no_range({
          limit: Math.round(WHOLE_FILE_LIMIT / (1024 * 1024)),
        }),
      };
    case "unreadable-zip":
      return { title: m.keep_stop_unreadable_zip() };
    case "several-files":
      return { title: m.keep_stop_several_files() };
    case "store-failed":
      return { title: m.keep_stop_store_failed() };
    case "device-full":
      return { title: m.keep_stop_device_full() };
    case "failed":
      return { title: m.keep_stop_failed() };
  }
}

const NO_ACTIONS: StopActions = { signIn: () => {}, open: () => {} };

export const stopTitle = (reason: KeepStop) =>
  stopNotice(reason, NO_ACTIONS).title;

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
  download: ItemKeep,
  actions: StopActions,
): NoticeContent | null {
  switch (download.state) {
    case "running":
    case "cancelled":
      return null;
    case "failed":
      return stopNotice(download.reason, actions);
    case "done":
      return {
        title:
          download.files === 0
            ? m.keep_notice_no_pdf()
            : m.keep_notice_done({ count: download.files }),
      };
  }
}

interface KeepMenu {
  readonly keep: KeepOnDeviceShape;
  readonly run: (effect: Effect.Effect<void>) => void;
  readonly section: string;
}

export interface KeepEntry {
  readonly title: string;
  readonly icon: string;
  readonly checked: boolean | null;
  readonly action: "keep" | "release";
}

export function keepEntries(status: KeepStatus): readonly KeepEntry[] {
  const download = status.kept ? status.download : null;
  if (download?.state === "running")
    return [
      {
        title: stopDownloadLabel(percentOf(download)),
        icon: "circle-stop",
        checked: null,
        action: "release",
      },
    ];
  const keepRow: KeepEntry = {
    title: m.keep_menu_keep(),
    icon: "arrow-down-to-line",
    checked: status.kept,
    action: status.kept ? "release" : "keep",
  };
  if (download?.state !== "failed") return [keepRow];
  return [
    keepRow,
    {
      title: m.keep_menu_retry(),
      icon: "rotate-ccw",
      checked: null,
      action: "keep",
    },
  ];
}

const addKeepItems = Effect.fnUntraced(function* (
  menu: Menu,
  itemKey: string,
  { keep, run, section }: KeepMenu,
) {
  const parsed = parseIndexedKey(itemKey);
  if (parsed === null) return;
  const key = formatIndexedKey(parsed.key, parsed.groupID);
  const status = yield* keep.status(key);
  for (const entry of keepEntries(status))
    menu.addItem((item) => {
      item
        .setSection(section)
        .setTitle(entry.title)
        .setIcon(entry.icon)
        .onClick(() =>
          run(entry.action === "keep" ? keep.keep(key) : keep.release(key)),
        );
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
        addKeepItems(menu, itemKey, {
          keep: keep.value,
          run: (effect) => bridge.runAndForget(effect),
          section: MENU_SECTION.info,
        }),
      );
  };
}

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

type Downloads = ReadonlyMap<string, FileDownload>;

interface KeepState {
  readonly kept: ReadonlySet<string>;
  readonly downloads: ReadonlyMap<string, Downloads>;
}

const summaryOf = (state: KeepState, itemKey: string) => {
  const files = state.downloads.get(itemKey);
  return files === undefined ? null : itemKeep(files.values());
};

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
      const device = yield* DeviceStorage;
      const bridge = yield* scopedBridge;
      const workspace = yield* Workspace;
      const fibers = yield* FiberMap.make<string>();
      const oneFile = yield* Semaphore.make(1);
      const saved = yield* device
        .load(KEPT_ITEMS_KEY)
        .pipe(
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning(
                "Could not read the kept set; starting empty",
              ).pipe(Effect.annotateLogs({ error })),
              null,
            ),
          ),
        );
      const state = yield* SubscriptionRef.make<KeepState>({
        kept: keptItemsOf(saved),
        downloads: new Map(),
      });

      const actions: StopActions = {
        signIn: () => {
          if (Option.isSome(entry))
            bridge.runAndForget(entry.value.activate(activeDocument.body));
        },
        open: (url) => {
          window.open(url);
        },
      };

      const save = (kept: ReadonlySet<string>) =>
        device
          .save(KEPT_ITEMS_KEY, kept.size === 0 ? null : [...kept])
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("The kept set was not saved").pipe(
                Effect.annotateLogs({ error }),
              ),
            ),
          );

      const updateFiles = (
        itemKey: string,
        next: (files: Downloads) => Downloads,
      ) =>
        SubscriptionRef.modifySome(state, (current) => {
          const files = current.downloads.get(itemKey);
          const stepped = files && next(files);
          return stepped === undefined || stepped === files
            ? [false, Option.none()]
            : [
                true,
                Option.some({
                  ...current,
                  downloads: new Map(current.downloads).set(itemKey, stepped),
                }),
              ];
        });

      const summary = (itemKey: string) =>
        Effect.map(SubscriptionRef.get(state), (current) =>
          summaryOf(current, itemKey),
        );

      const pdfsOf = Effect.fnUntraced(function* (itemKey: string) {
        const items = yield* reads.reads.ItemsByIndexedKeys({
          indexedKeys: [itemKey],
        });
        const item = items.get(itemKey);
        if (item === undefined) return [];
        const attachments = yield* reads.reads.AttachmentsAt({
          itemID: item.itemID,
        });
        return attachments
          .filter(
            ({ linkMode, contentType, path }) =>
              linkMode !== null &&
              STORED_FILE_LINK_MODES.has(linkMode) &&
              isPdfAttachment(contentType, path ?? ""),
          )
          .map(({ key }) => key);
      });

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
          const presence = yield* storedPresence(store, file, owner);
          yield* report({
            kind: "start",
            done: presentBytes(presence),
            total: file.size,
          });
          if (file.kind === "whole") {
            const download = Effect.gen(function* () {
              const whole = yield* writeWholeFile(
                { store, source: file, owner },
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

      const downloadOf = Effect.fnUntraced(
        function* (
          attachment: AttachmentRef,
          itemKey: string,
          report: (event: DownloadEvent) => Effect.Effect<void>,
        ): Effect.fn.Return<
          { readonly download: Effect.Effect<void, KeepStopped> } | null,
          KeepStopped | StoreFailed
        > {
          const attachmentKey = attachment.key;
          const stored = yield* store.find(attachmentKey);
          if (Option.isNone(stored))
            return yield* fetchFile(attachment, itemKey, report);
          const { file, owner } = stored.value;
          const named = yield* namedFile(attachment);
          const presence = yield* storedPresence(store, file, {
            ...owner,
            itemKey,
          });
          const whole = rangesToKeep(presence, file.size).length === 0;
          const current = named === null || named.md5 === file.md5;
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
          const onDevice = Effect.andThen(
            report({ kind: "start", done: file.size, total: file.size }),
            report({ kind: "finish" }),
          );
          if (whole && current) return yield* Effect.as(onDevice, null);
          if (!whole) return yield* fetchFile(attachment, itemKey, report);
          const keepsStored = (stop: KeepStopped) =>
            Effect.logInfo(
              "A keep kept the stored file while the newer one is not on this device",
            ).pipe(
              Effect.annotateLogs({
                itemKey,
                attachmentKey,
                reason: stop.reason,
              }),
              Effect.andThen(onDevice),
            );
          const next = yield* fetchFile(attachment, itemKey, report).pipe(
            Effect.catchTag("StoreFailed", (failure) => storeStop(failure)),
            Effect.catchTag("KeepStopped", (stop) =>
              Effect.as(keepsStored(stop), null),
            ),
          );
          return next === null
            ? null
            : {
                download: Effect.catchTag(
                  next.download,
                  "KeepStopped",
                  (stop) => keepsStored(stop),
                ),
              };
        },
        Effect.catchTag("StoreFailed", (failure) => storeStop(failure)),
      );

      const fillItem = (itemKey: string, notice: Effect.Effect<void>) =>
        Effect.gen(function* () {
          const pdfs = yield* pdfsOf(itemKey).pipe(
            Effect.catch((error) =>
              Effect.as(
                Effect.logWarning("The PDFs of a kept item were not read").pipe(
                  Effect.annotateLogs({ error }),
                ),
                null,
              ),
            ),
          );
          const unread: FileDownload = {
            state: "failed",
            reason: "failed",
            total: 0,
          };
          const files: Downloads = new Map(
            pdfs === null
              ? [["", unread]]
              : pdfs.map((key): [string, FileDownload] => [key, QUEUED]),
          );
          yield* SubscriptionRef.update(state, (current) => ({
            ...current,
            downloads: new Map(current.downloads).set(itemKey, files),
          }));
          yield* notice;
          const reportOf = (key: string) => (event: DownloadEvent) =>
            updateFiles(itemKey, (current) => {
              const download = current.get(key) ?? QUEUED;
              const next = stepDownload(download, event);
              const stepped = new Map(current).set(key, next);
              const looksTheSame =
                next === download ||
                (event.kind === "progress" &&
                  percentOf(itemKeep(stepped.values())) ===
                    percentOf(itemKeep(current.values())));
              return looksTheSame ? current : stepped;
            }).pipe(
              Effect.flatMap((updated) => (updated ? notice : Effect.void)),
            );
          const sized: [string, Effect.Effect<void, KeepStopped>][] = [];
          const item = parseIndexedKey(itemKey);
          const groupID = item?.groupID ?? null;
          for (const key of pdfs ?? []) {
            const next = yield* downloadOf(
              { key, groupID },
              item?.key ?? itemKey,
              reportOf(key),
            ).pipe(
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
        }).pipe(
          Effect.onInterrupt(() =>
            updateFiles(
              itemKey,
              (files) =>
                new Map(
                  Array.from(files, ([key, download]) => [
                    key,
                    stepDownload(download, { kind: "cancel" }),
                  ]),
                ),
            ),
          ),
          Effect.annotateLogs({ itemKey }),
        );

      const withNotice = (itemKey: string) =>
        Effect.gen(function* () {
          const progress = (download: ItemKeep | null): NoticeContent => ({
            title: m.keep_notice_downloading(),
            progress:
              download?.state === "running" && percentOf(download) !== null
                ? { value: download.done, max: download.total }
                : download?.state === "done"
                  ? { value: 1, max: 1 }
                  : "indeterminate",
            actions: [
              {
                label: m.modal_cancel(),
                run: () => bridge.runAndForget(release(itemKey)),
              },
            ],
          });
          const started = yield* summary(itemKey);
          const startedAt = yield* Clock.currentTimeMillis;
          let loggedAt = startedAt;
          yield* Effect.logInfo("A keep of a paper started").pipe(
            Effect.annotateLogs({ itemKey, ms: 0 }),
          );
          const notice = yield* notifier.show(progress(started), {
            duration: 0,
          });
          yield* fillItem(
            itemKey,
            Effect.gen(function* () {
              const download = yield* summary(itemKey);
              yield* notice.setMessage(progress(download));
              const now = yield* Clock.currentTimeMillis;
              if (download?.state !== "running" || now - loggedAt < 1000)
                return;
              loggedAt = now;
              yield* Effect.logInfo("A keep of a paper runs").pipe(
                Effect.annotateLogs({
                  itemKey,
                  done: download.done,
                  total: download.total,
                  ms: now - startedAt,
                }),
              );
            }),
          ).pipe(
            Effect.ensuring(notice.hide),
            Effect.onExit((exit) =>
              Effect.gen(function* () {
                yield* Effect.logInfo("A keep of a paper ended").pipe(
                  Effect.annotateLogs({
                    itemKey,
                    ...(yield* summary(itemKey)),
                    ...(Exit.isFailure(exit) &&
                    Cause.hasInterruptsOnly(exit.cause)
                      ? { state: "cancelled" }
                      : {}),
                    ms: (yield* Clock.currentTimeMillis) - startedAt,
                  }),
                );
              }),
            ),
          );
          const download = yield* summary(itemKey);
          const outcome =
            download === null ? null : outcomeNotice(download, actions);
          if (outcome !== null) yield* notifier.show(outcome);
        });

      const keep = Effect.fn("KeepOnDevice.keep")(function* (itemKey: string) {
        const kept = yield* SubscriptionRef.modify(state, (current) => {
          const next = new Set(current.kept).add(itemKey);
          return [
            next,
            {
              kept: next,
              downloads: new Map(current.downloads).set(
                itemKey,
                new Map([["", QUEUED]]),
              ),
            },
          ];
        });
        yield* save(kept);
        yield* FiberMap.run(fibers, itemKey, withNotice(itemKey));
      });

      const release = Effect.fn("KeepOnDevice.release")(function* (
        itemKey: string,
      ) {
        const [kept, running] = yield* SubscriptionRef.modify(
          state,
          (current) => {
            const next = new Set(current.kept);
            next.delete(itemKey);
            const download = summaryOf(current, itemKey);
            return [
              [next, download?.state === "running"] as const,
              { ...current, kept: next },
            ];
          },
        );
        yield* save(kept);
        yield* FiberMap.remove(fibers, itemKey);
        yield* SubscriptionRef.update(state, (current) => {
          const downloads = new Map(current.downloads);
          downloads.delete(itemKey);
          return { ...current, downloads };
        });
        if (running) yield* notifier.show(m.keep_notice_cancelled());
      });

      const fill = Effect.gen(function* () {
        const { kept } = yield* SubscriptionRef.get(state);
        yield* Effect.forEach(
          [...kept],
          (itemKey) =>
            FiberMap.run(fibers, itemKey, fillItem(itemKey, Effect.void), {
              onlyIfMissing: true,
            }).pipe(Effect.flatMap((fiber) => Fiber.await(fiber))),
          { concurrency: 1, discard: true },
        );
      }).pipe(Effect.withSpan("KeepOnDevice.fill"));

      yield* Effect.forkScoped(
        Stream.runForEach(fillTriggers(reads, options.quiet), () => fill),
      );

      const shape: KeepOnDeviceShape = {
        status: Effect.fn("KeepOnDevice.status")(function* (
          itemKey: string,
        ): Effect.fn.Return<KeepStatus> {
          const current = yield* SubscriptionRef.get(state);
          return current.kept.has(itemKey)
            ? { kept: true, download: summaryOf(current, itemKey) }
            : { kept: false };
        }),
        keep,
        release,
        fill,
        changes: SubscriptionRef.changes(state).pipe(Stream.as(undefined)),
      };

      yield* workspace.onZotLitMenu(
        "zotlit:item-menu",
        (menu, { indexedKey }) =>
          addKeepItems(menu, indexedKey, {
            keep: shape,
            run: (effect) => bridge.runAndForget(effect),
            section: MENU_SECTION.open,
          }),
      );

      return KeepOnDevice.of(Option.some(shape));
    }).pipe(withLogCategory("keep-on-device")),
  );
