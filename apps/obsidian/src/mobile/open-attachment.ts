import type { Duration } from "effect";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberHandle,
  FiberMap,
  Layer,
  Option,
  Result,
  Schema,
  Scope,
} from "effect";
import type { PaneType, View, ViewState, WorkspaceLeaf } from "obsidian";

import {
  parsePassageUri,
  subpathOf,
  TargetOpener,
} from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type {
  OpenOutcome,
  OpenTarget,
  PageTarget,
  PassageText,
} from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { ATTACHMENT_SOURCE_OWNER } from "@zotlit/annotations/obsidian/pdf-reader/attachment-source.ts";
import { ReaderOpenFailed } from "@zotlit/annotations/obsidian/pdf-reader/service.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  ReaderConnection,
  whileConnected,
} from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import type {
  ReaderStatus,
  ReaderStatusAction,
} from "@zotlit/annotations/obsidian/reader-connection/status.ts";
import {
  readerInstalled,
  readerStatus,
  readerStatusCopy,
  runReaderAction,
} from "@zotlit/annotations/obsidian/reader-connection/status.ts";
import type { Attachment } from "@zotlit/db";
import { itemWebUrl } from "@zotlit/db";
import { markupToPlainText } from "@zotlit/db/annotation-markup";
import { linePricingUrl } from "@zotlit/device-grant/cloud.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { loadingNotice } from "@zotlit/obsidian-kit/notice.ts";
import {
  Notifier,
  reportOutcome,
  withOutcome,
} from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { titleOf } from "@zotlit/plugin-kernel/item-summary.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  AttachmentRef,
  FileSyncSourceId,
  SourceNeed,
  SourceReason,
} from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { writeWholeFile } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import { storeBackedSource } from "@zotlit/plugin-services/core/attachment-file/stored-source.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { isPdfAttachment } from "@zotlit/plugin-services/core/attachment-resolver/pdf-attachment.ts";
import {
  FileSync,
  SOURCE_NAMES,
} from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { AttachmentSpace } from "@zotlit/plugin-services/obsidian/attachment-file/space.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type {
  AttachmentSource,
  FileIdentity,
  FileUnavailableReason,
  RangedSource,
  WholeSource,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  matchesLibrary,
  BytesHeld,
  collectWhole,
  downloadOfBytes,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import type {
  ByteRange,
  FileOwner,
  PresenceMap,
  StoredAttachment,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import {
  AttachmentStore,
  isOutOfSpace,
  missingRanges,
  presenceOf,
  presentBytes,
  StoreFailed,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { OpenEntry, OpenEvent, Opens } from "./open-progress.ts";
import { isRunning, makeOpens } from "./open-progress.ts";
import {
  NOT_IN_SOURCE,
  PassageDialog,
  passageLinkOf,
  passageOf,
} from "./passage-view.ts";

const openFailedNotice = (error: unknown) =>
  isOutOfSpace(error)
    ? m.notice_attachment_open_device_full()
    : m.notice_attachment_open_failed();

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type PdfReader = NonNullable<ReturnType<ReaderApi["readerOf"]>>;
type DocumentSource = Parameters<ReaderApi["openSource"]>[0];
type SourceResolver = Parameters<ReaderApi["addSourceResolver"]>[0];
type ReaderProgress = NonNullable<Parameters<SourceResolver["resolve"]>[2]>;
type ReaderExtension = Parameters<ReaderApi["addExtension"]>[0];

export interface MobileOpensShape {
  readonly opens: Opens;
  readonly openItem: (itemKey: string, pane: PaneType | boolean) => void;
  readonly stop: (itemKey: string) => void;
}

export class MobileOpens extends Context.Service<
  MobileOpens,
  MobileOpensShape
>()("zotlit/attachment-open/MobileOpens") {}

const placeOf = (offset: number, length: number, size: number) => {
  if (offset === 0) return "head";
  if (offset + length >= size) return "tail";
  return "body";
};

const SOURCE_OWNER_NAME = "ZotLit";

const decodeSourceViewState = Schema.decodeUnknownOption(
  Schema.Struct({
    source: Schema.Struct({
      owner: Schema.Literal(ATTACHMENT_SOURCE_OWNER),
      key: Schema.String,
    }),
  }),
);

const showsSourceOf = (key: string, { state }: ViewState) =>
  Option.exists(
    decodeSourceViewState(state),
    ({ source }) => source.key === key,
  );

/**
 * How long after the last open eviction waits. The store serves one call at a
 * time, and the first count after a start reads every stored file (about
 * 0.4 s for 500 files in desktop Chromium), so it waits until the first pages
 * of the open have been read.
 */
export const EVICT_AFTER_OPEN: Duration.Input = "3 seconds";

export function openAttachmentKeys(
  leaves: readonly Pick<WorkspaceLeaf, "getViewState">[],
): readonly string[] {
  return leaves.flatMap((leaf) =>
    decodeSourceViewState(leaf.getViewState().state).pipe(
      Option.flatMapNullishOr(({ source }) => parseIndexedKey(source.key)),
      Option.match({ onNone: () => [], onSome: ({ key }) => [key] }),
    ),
  );
}

/**
 * Why Open on Mobile shows a notice in place of the ZotLit Reader, in the
 * order `open` checks: the user hears the first one that holds.
 *
 * | Refusal | Why it stands here |
 * |---|---|
 * | `not-pdf` | The Reader opens only PDFs, so no sign-in or download would help. |
 * | the need of the source | A sign-in, the API key of the online library, or the WebDAV address, user name and password. |
 * | the answer of the source | Offline, no plan, no file, a web snapshot, a file over the limit, a key with no file access, a pause. |
 * | `reader` | A free step, worth it only once the source holds the file. |
 * | `file-changed` | The download differs from the file that the replica names. |
 *
 * `not-in-source` and `offline` name the source that answered.
 */
export type OpenRefusal =
  | SourceNeed
  | {
      readonly kind: "not-in-source" | "offline";
      readonly source: FileSyncSourceId;
    }
  | Exclude<
      FileUnavailableReason,
      { readonly kind: "not-in-source" | "offline" | "group-library" }
    >
  | { readonly kind: "file-changed" | "not-pdf" }
  | {
      readonly kind: "reader";
      readonly status: Exclude<ReaderStatus, "connected">;
    };

export interface RefusalActions {
  readonly web: string | null;
  readonly cloud: boolean;
  readonly signIn: () => void;
  readonly open: (url: string) => void;
  readonly runReaderAction: (action: ReaderStatusAction) => void;
}

export const ZOTERO_KEYS_URL = "https://www.zotero.org/settings/keys";

const MIB = 1024 * 1024;
const GB = 1_000_000_000;
const CLOUD_FILE_LIMIT = 200_000_000;

function overSizeTitle({
  size,
  limit,
}: Extract<OpenRefusal, { readonly kind: "over-size-limit" }>): string {
  if (size === null) return m.notice_open_mobile_size_unknown();
  return limit >= GB
    ? m.notice_open_mobile_over_file_limit({ limit: Math.round(limit / GB) })
    : m.notice_open_mobile_over_size({ limit: Math.round(limit / MIB) });
}

const cloudOffer = (
  { size }: { readonly size: number | null },
  { cloud }: RefusalActions,
): Pick<NoticeContent, "lines"> =>
  cloud && (size === null || size <= CLOUD_FILE_LIMIT)
    ? { lines: [m.notice_open_mobile_over_size_cloud()] }
    : {};

const READER_TITLES: Record<
  Exclude<ReaderStatus, "connected">,
  () => string
> = {
  install: () => m.notice_open_mobile_reader_install(),
  "turn-on": () => m.notice_open_mobile_reader_turn_on(),
  "update-reader": () =>
    m.notice_open_mobile_reader_update({ plugin: "ZotLit Reader" }),
  "update-zotlit": () =>
    m.notice_open_mobile_reader_update({ plugin: "ZotLit" }),
};

const OFFLINE: Record<FileSyncSourceId, () => string> = {
  "zotero-storage": () => m.notice_open_mobile_zotero_storage_offline(),
  "zotlit-cloud": () => m.notice_open_mobile_offline(),
  webdav: () => m.notice_open_mobile_webdav_offline(),
};

export function refusalNotice(
  refusal: OpenRefusal,
  actions: RefusalActions,
): NoticeContent {
  const { web } = actions;
  const onZotero =
    web === null
      ? []
      : [
          {
            label: m.notice_open_mobile_web_action(),
            run: () => actions.open(web),
          },
        ];
  switch (refusal.kind) {
    case "not-in-source":
      return {
        title: NOT_IN_SOURCE[refusal.source](),
        actions: onZotero,
      };
    case "over-size-limit":
      return {
        title: overSizeTitle(refusal),
        ...cloudOffer(refusal, actions),
        actions: onZotero,
      };
    case "no-file-access":
      return {
        title: m.notice_open_mobile_no_file_access(),
        actions: [
          {
            label: m.notice_open_mobile_key_settings_action(),
            run: () => actions.open(ZOTERO_KEYS_URL),
          },
        ],
      };
    case "no-api-key":
      return {
        title:
          __CLOUD_LINE__ === null
            ? m.notice_open_mobile_no_api_key()
            : m.notice_open_mobile_no_zotero_access(),
        actions: onZotero,
      };
    case "rate-limited":
      return { title: m.notice_open_mobile_rate_limited() };
    case "file-changed":
      return { title: m.notice_open_mobile_file_changed() };
    case "several-files":
      return { title: m.notice_open_mobile_several_files(), actions: onZotero };
    case "not-pdf":
      return { title: m.notice_open_mobile_not_pdf(), actions: onZotero };
    case "plan-required":
      return {
        title: m.notice_open_mobile_plan_required(),
        lines: [m.notice_open_mobile_use_zotero_storage()],
        actions: [
          {
            label: m.notice_open_mobile_plans_action(),
            run: () => actions.open(linePricingUrl()),
          },
        ],
      };
    case "signed-out":
      return {
        title: m.notice_open_mobile_signed_out(),
        lines: [m.notice_open_mobile_use_zotero_storage()],
        actions: [
          { label: m.settings_account_sign_in_action(), run: actions.signIn },
        ],
      };
    case "offline":
      return { title: OFFLINE[refusal.source]() };
    case "webdav-setup":
      return { title: m.notice_open_mobile_webdav_setup() };
    case "webdav-refused":
      return {
        title: m.notice_open_mobile_webdav_refused(),
        lines: [m.notice_open_mobile_webdav_refused_address()],
      };
    case "webdav-digest":
      return { title: m.notice_open_mobile_webdav_digest() };
    case "no-range":
      return {
        title: m.notice_open_mobile_webdav_no_range({
          limit: Math.round(refusal.limit / MIB),
        }),
        ...cloudOffer(refusal, actions),
        actions: onZotero,
      };
    case "unreadable-zip":
      return {
        title: m.notice_open_mobile_unreadable_zip(),
        actions: onZotero,
      };
    case "reader": {
      const { action } = readerStatusCopy(refusal.status);
      return {
        title: READER_TITLES[refusal.status](),
        actions:
          action === null
            ? []
            : [
                {
                  label: action.label,
                  run: () => actions.runReaderAction(action),
                },
              ],
      };
    }
  }
}

type ServeRange = (
  offset: number,
  length: number,
  read: Effect.Effect<Uint8Array, SourceReadFailed>,
) => Effect.Effect<Uint8Array, SourceReadFailed>;

const documentSource = (
  {
    key,
    name,
    source,
  }: { key: string; name: string; source: AttachmentSource },
  run: <A, E>(effect: Effect.Effect<A, E>, signal: AbortSignal) => Promise<A>,
  serve: ServeRange,
): DocumentSource => {
  const named = {
    key,
    name,
    md5: source.md5,
    owner: ATTACHMENT_SOURCE_OWNER,
    ownerName: SOURCE_OWNER_NAME,
  };
  return source.kind === "ranged"
    ? {
        kind: "ranged",
        ...named,
        size: source.size,
        read: (offset, length, signal) =>
          run(serve(offset, length, source.read(offset, length)), signal),
      }
    : {
        kind: "whole",
        ...named,
        read: (signal) => run(collectWhole(source), signal),
      };
};

interface StoredFile extends StoredAttachment {
  readonly presence: PresenceMap;
}

const holdsAll = ({ file, presence }: StoredFile) =>
  missingRanges(presence, { start: 0, end: file.size }).length === 0;

const sameFile = (a: FileIdentity, b: FileIdentity) =>
  a.md5 === b.md5 && a.size === b.size;

type Choice =
  | { readonly kind: "refused"; readonly refusal: OpenRefusal }
  | {
      readonly kind: "chosen";
      readonly name: string;
      readonly source: AttachmentSource;
    };

const refuse = (refusal: OpenRefusal): Choice => ({ kind: "refused", refusal });

const chosen = (name: string, source: AttachmentSource): Choice => ({
  kind: "chosen",
  name,
  source,
});

const direct = (name: string, located: AttachmentSource): Choice =>
  located.kind === "whole" && located.size > WHOLE_FILE_LIMIT
    ? refuse({
        kind: "over-size-limit",
        size: located.size,
        limit: WHOLE_FILE_LIMIT,
      })
    : chosen(name, located);

const READ_ONCE: ReadonlySet<SourceReadFailed["reason"]> = new Set([
  "gone",
  "refused",
  "stalled",
]);

const readsNoRange = SourceReadFailed.make({
  reason: "failed",
  message: "A whole source reads no range.",
});

const replacedInStore = SourceReadFailed.make({
  reason: "changed",
  message: "The store holds a newer file of this attachment now.",
});

const sourceRefusal = (reason: string, message: string) =>
  Object.assign(new Error(message), { reason });

const stoppedRefusal = () =>
  sourceRefusal("stopped", m.notice_open_mobile_stopped());

const answered = (
  source: FileSyncSourceId,
  reason: SourceNeed | SourceReason,
): OpenRefusal =>
  reason.kind === "not-in-source" || reason.kind === "offline"
    ? { kind: reason.kind, source }
    : reason;

const NO_ACTIONS: RefusalActions = {
  web: null,
  cloud: false,
  signIn: () => {},
  open: () => {},
  runReaderAction: () => {},
};

interface OpenRequest {
  readonly target: OpenTarget;
  readonly attachment: AttachmentRef;
  readonly pane: PaneType | boolean;
}

interface TrackedOpen extends OpenRequest {
  readonly entry: OpenEntry;
}

interface ShownFile {
  readonly md5: string | null;
  readonly closed: Deferred.Deferred<never>;
}

interface ShownTab {
  readonly tab: WorkspaceLeaf;
  readonly reader: PdfReader;
}

interface Watch {
  readonly onStoreFailed: (failure: StoreFailed) => Effect.Effect<void>;
  readonly track: Track;
}

export const isStandalone = ({
  parentItemID,
}: Pick<Attachment, "parentItemID">) => parentItemID === null;

export const itemKeyOf = (
  reads: LibrarySource["Service"]["reads"],
  attachment: { readonly key: string },
  indexedKey: string,
) =>
  reads
    .AttachmentSources({ attachmentKeys: [indexedKey], username: null })
    .pipe(
      Effect.map(({ attachments, parentItems }) => {
        const found = attachments.find(
          (candidate) => candidate.indexedKey === indexedKey,
        );
        if (found === undefined) return Option.none<string>();
        if (isStandalone(found)) return Option.some(attachment.key);
        return Option.fromNullishOr(
          parentItems.find(({ itemID }) => itemID === found.parentItemID)?.key,
        );
      }),
      Effect.orElseSucceed(() => Option.none<string>()),
    );

interface Track {
  compared(
    stored: string,
    replica: string | null,
    path: "stored" | "locate",
  ): Effect.Effect<void>;
  chose(source: FileSyncSourceId, stored: boolean): Effect.Effect<void>;
  readsFrom(source: FileSyncSourceId | "device"): Effect.Effect<void>;
  addressed(ms: number, answer: string): Effect.Effect<void>;
  downloading(from: FileSyncSourceId, total: number): Effect.Effect<void>;
  bytes(
    from: FileSyncSourceId,
    added: number,
    total: number | null,
  ): Effect.Effect<void>;
  reading(from: FileSyncSourceId, offset: number, length: number): RangeRead;
  served(offset: number, length: number): Effect.Effect<void>;
  range(read: {
    readonly offset: number;
    readonly bytes: number;
    readonly ms: number;
    readonly size: number;
  }): Effect.Effect<void>;
}

interface RangeRead {
  readonly arrived: (bytes: number) => Effect.Effect<void>;
  readonly ended: (
    exit: Exit.Exit<Uint8Array, SourceReadFailed>,
  ) => Effect.Effect<void>;
}

const REPORT_EVERY_MS = 100;

const countedSource = <S extends AttachmentSource>(
  track: Track,
  from: FileSyncSourceId,
  source: S,
): S =>
  source.kind === "ranged"
    ? {
        ...source,
        read: (offset: number, length: number) =>
          Effect.gen(function* () {
            const start = yield* Clock.currentTimeMillis;
            const read = track.reading(from, offset, length);
            const bytes = yield* source.read(offset, length).pipe(
              Effect.provideService(BytesHeld, read.arrived),
              Effect.onExit((exit) => read.ended(exit)),
            );
            const ms = (yield* Clock.currentTimeMillis) - start;
            yield* track.range({
              offset,
              bytes: bytes.byteLength,
              ms,
              size: source.size,
            });
            return bytes;
          }),
      }
    : source;

const counted = (
  track: Track,
  from: FileSyncSourceId,
  network: Effect.Effect<RangedSource, SourceReadFailed>,
) => Effect.map(network, (source) => countedSource(track, from, source));

const STORAGE_PATH_PREFIX = "storage:";

const storedName = (path: string | null, key: string) =>
  path?.startsWith(STORAGE_PATH_PREFIX)
    ? path.slice(STORAGE_PATH_PREFIX.length)
    : `${key}.pdf`;

class CopyFailed extends Schema.TaggedError<
  CopyFailed,
  { readonly brand: unique symbol }
>()("CopyFailed", { cause: Schema.Defect() }) {}

export const layerMobileTargetOpener = Layer.effectContext(
  Effect.gen(function* () {
    const notifier = yield* Notifier;
    const library = yield* LibrarySource;
    const connection = yield* ReaderConnection;
    const entry = yield* AccountEntry;
    const fileSync = yield* FileSync;
    const cloud = fileSync.offered.some(({ id }) => id === "zotlit-cloud");
    const app = yield* ObsidianApp;
    const workspace = yield* Workspace;
    const bridge = yield* scopedBridge;
    const store = yield* AttachmentStore;
    const space = yield* AttachmentSpace;
    const scope = yield* Effect.scope;
    const eviction = yield* FiberHandle.make();
    const evictLater = Option.match(space, {
      onNone: () => Effect.void,
      onSome: ({ evict }) =>
        FiberHandle.run(
          eviction,
          Effect.sleep(EVICT_AFTER_OPEN).pipe(
            Effect.andThen(Effect.uninterruptible(evict)),
          ),
        ).pipe(Effect.asVoid),
    });
    let webViewNoticeShown = false;
    const username = library.reads.SourceIdentity({}).pipe(
      Effect.map((identity) =>
        identity.kind === "web-api" ? identity.username : null,
      ),
      Effect.orElseSucceed(() => null),
    );
    const run = <A, E>(effect: Effect.Effect<A, E>, signal: AbortSignal) =>
      bridge.runPromise(effect, { signal });
    const opens = makeOpens(() => bridge.runSync(Clock.currentTimeMillis));
    const fibers = yield* FiberMap.make<number>();

    const stage = (
      entry: OpenEntry,
      message: string,
      fields: Readonly<Record<string, unknown>> = {},
    ) =>
      Effect.logInfo(message).pipe(
        Effect.annotateLogs({
          openId: entry.trace.openId,
          ms: opens.since(entry),
          ...fields,
        }),
        withLogCategory("attachment-open"),
      );

    const servedTo = (
      entry: OpenEntry,
      track: Track,
      { md5 }: FileIdentity,
    ): ServeRange => {
      entry.md5 = md5;
      let asked = 0;
      const failedOnce = new Set<string>();
      const isLastRead = (
        reason: SourceReadFailed["reason"],
        range: string,
      ) => {
        if (reason === "changed") return false;
        if (READ_ONCE.has(reason) || failedOnce.has(range)) return true;
        failedOnce.add(range);
        return false;
      };
      return (offset, length, read) =>
        Effect.suspend(() => {
          if (entry.state.kind === "stopped") return Effect.interrupt;
          const first = asked++ === 0;
          entry.trace.readerReads++;
          const askedAt = opens.since(entry);
          const fields = { offset, length };
          const readMs = () => opens.since(entry) - askedAt;
          return (
            first
              ? stage(entry, "The Reader asked for its first range", fields)
              : Effect.void
          ).pipe(
            Effect.andThen(read),
            Effect.tap((bytes) => track.served(offset, bytes.byteLength)),
            Effect.tap((bytes) =>
              first
                ? stage(entry, "The Reader got its first range", {
                    ...fields,
                    bytes: bytes.byteLength,
                    readMs: readMs(),
                  })
                : Effect.void,
            ),
            Effect.tapError((error) =>
              Effect.logWarning(
                "A range that the Reader asked for failed",
              ).pipe(
                Effect.annotateLogs({
                  openId: entry.trace.openId,
                  ...fields,
                  readMs: readMs(),
                  error,
                }),
                withLogCategory("attachment-open"),
                Effect.andThen(
                  isLastRead(error.reason, `${offset}+${length}`)
                    ? end(entry, { kind: "failed", reason: error.reason })
                    : Effect.void,
                ),
              ),
            ),
          );
        });
    };

    const showsPdf = (leaf: WorkspaceLeaf) =>
      Effect.map(
        connection.current,
        (reader) =>
          reader.status === "connected" &&
          reader.api.readerOf(leaf.view) !== null,
      );

    const leave = (tab: WorkspaceLeaf, origin: WorkspaceLeaf | null) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const shown = (yield* workspace.activeLeaf) === tab;
          if (tab.history.backHistory.length > 0) void tab.history.back();
          else tab.detach();
          if (
            !shown ||
            origin === null ||
            origin === tab ||
            !(yield* workspace.leaves).includes(origin)
          )
            return;
          yield* workspace.setActiveLeaf(origin, { focus: true });
          // Only a reveal opens the side drawer that the tab closed.
          yield* Effect.forkIn(
            Effect.ignore(workspace.revealLeaf(origin)),
            scope,
            { startImmediately: true },
          );
        }),
      );

    const letGo = (entry: OpenEntry) =>
      Effect.gen(function* () {
        const { tab, state } = entry;
        if (tab === null) return;
        const lets =
          state.kind === "stopped" ||
          (state.kind === "failed" && !(yield* showsPdf(tab)));
        if (!lets) return;
        entry.tab = null;
        yield* leave(tab, entry.origin);
      });

    const closeStaleTabs = (entry: OpenEntry) =>
      Effect.gen(function* () {
        const { staleTabs, attachmentKey } = entry;
        entry.staleTabs = [];
        if (attachmentKey === null) return;
        for (const leaf of staleTabs)
          if (
            showsSourceOf(attachmentKey, leaf.getViewState()) &&
            !(yield* showsPdf(leaf))
          )
            leaf.detach();
      });

    const end = (entry: OpenEntry, event: OpenEvent) =>
      Effect.suspend(() => {
        if (!isRunning(entry.state)) return Effect.void;
        const { state } = opens.step(entry, event);
        if (isRunning(state)) return Effect.void;
        return Effect.logInfo("An open of an attachment ended").pipe(
          Effect.annotateLogs({
            ...entry.trace,
            outcome: state.kind,
            ...(state.kind === "failed" ? { reason: state.reason } : {}),
            ms: opens.since(entry),
          }),
          withLogCategory("attachment-open"),
          Effect.andThen(state.kind === "failed" ? letGo(entry) : Effect.void),
        );
      });

    const drawn = (entry: OpenEntry) =>
      Effect.suspend(() => {
        if (!isRunning(entry.state)) return Effect.void;
        entry.trace.drawnMs = opens.since(entry);
        entry.trace.bytesBeforeDrawn = entry.trace.networkBytes;
        return Effect.andThen(
          end(entry, { kind: "drawn" }),
          closeStaleTabs(entry),
        );
      });

    const waits = (entry: OpenEntry) =>
      Effect.suspend(() => {
        if (!isRunning(entry.state)) return Effect.void;
        return stage(
          entry,
          "The Reader holds the first page of an open and waits for its tab",
        ).pipe(
          Effect.andThen(end(entry, { kind: "waits" })),
          Effect.andThen(closeStaleTabs(entry)),
        );
      });

    const trackOf = (
      entry: OpenEntry,
      report: ReaderProgress | null,
    ): Track => {
      let received = 0;
      let loggedAt = 0;
      let downloadFrom = 0;
      let sourceNamed = false;
      let arrivedAny = false;
      let held = presenceOf([]);
      const arriving = new Set<{ readonly start: number; end: number }>();
      const kept = new Map<string, { readonly start: number; end: number }>();
      let named: FileSyncSourceId | null = null;
      let reportedAt = Number.NEGATIVE_INFINITY;
      let latest: Parameters<ReaderProgress>[0] | null = null;
      let trailing = false;
      const { trace } = entry;
      const sendLatest = () => {
        reportedAt = opens.since(entry);
        if (latest !== null) report?.(latest);
      };
      const tell = (
        progress: Parameters<ReaderProgress>[0],
        now = false,
      ): Effect.Effect<void> =>
        Effect.suspend(() => {
          if (report === null) return Effect.void;
          latest = progress;
          const since = opens.since(entry) - reportedAt;
          if (now || since >= REPORT_EVERY_MS) {
            sendLatest();
            return Effect.void;
          }
          if (trailing) return Effect.void;
          trailing = true;
          return Effect.asVoid(
            Effect.forkIn(
              Effect.delay(
                Effect.sync(() => {
                  trailing = false;
                  sendLatest();
                }),
                REPORT_EVERY_MS - since,
              ),
              scope,
            ),
          );
        });
      const holds = () =>
        Effect.suspend(() => {
          if (named === null) return Effect.void;
          return tell({
            from: SOURCE_NAMES[named](),
            received: trace.networkBytes,
            held: presentBytes(
              presenceOf([...held, ...arriving, ...kept.values()]),
            ),
          });
        });
      const network = (
        from: FileSyncSourceId,
        added: number,
        total: number | null,
      ) => {
        const first = !arrivedAny;
        arrivedAny = true;
        trace.networkBytes += added;
        if (isRunning(entry.state))
          opens.step(entry, { kind: "bytes", from, added, total });
        return first
          ? stage(entry, "The first bytes of an open arrived")
          : Effect.void;
      };
      const keep = (range: ByteRange) =>
        Effect.suspend(() => {
          held = presenceOf([...held, range]);
          return holds();
        });
      return {
        compared: (stored, replica, path) =>
          stage(
            entry,
            "An open compared the stored file with the file that the online library names",
            { storedMd5: stored, replicaMd5: replica, path },
          ),
        chose: (source, stored) =>
          Effect.suspend(() => {
            trace.source = source;
            trace.stored = stored;
            if (stored && isRunning(entry.state))
              opens.step(entry, { kind: "on-device" });
            return stage(entry, "An open chose its source", {
              source,
              stored,
            });
          }),
        readsFrom: (source) =>
          Effect.sync(() => {
            if (source === "device" && !sourceNamed) return;
            if (source !== "device")
              opens.step(entry, {
                kind: "bytes",
                from: source,
                added: 0,
                total: null,
              });
            sourceNamed = source !== "device";
            report?.(
              source === "device"
                ? { received }
                : { from: SOURCE_NAMES[source](), received },
            );
          }),
        downloading: (from, total) =>
          Effect.sync(() => {
            downloadFrom = opens.since(entry);
            report?.({ from: SOURCE_NAMES[from](), received: 0, total });
          }),
        addressed: (ms, answer) =>
          Effect.suspend(() => {
            trace.addressMs = ms;
            return stage(entry, "The source answered where the file is", {
              addressMs: ms,
              answer,
            });
          }),
        bytes: (from, added, total) =>
          Effect.suspend(() => {
            received += added;
            const ms = opens.since(entry);
            const lines: Effect.Effect<void>[] = [
              network(from, added, total),
              tell(
                {
                  from: SOURCE_NAMES[from](),
                  received,
                  ...(total === null ? {} : { total }),
                },
                total !== null && received >= total,
              ),
            ];
            if (total !== null && received >= total) {
              trace.networkReads++;
              trace.networkMs += ms - downloadFrom;
              trace.slowestReadMs = Math.max(
                trace.slowestReadMs,
                ms - downloadFrom,
              );
              lines.push(
                stage(entry, "The download of an open ended", {
                  bytes: received,
                }),
              );
            } else if (total !== null && ms - loggedAt >= 1000) {
              loggedAt = ms;
              lines.push(
                stage(entry, "The download of an open runs", {
                  received,
                  total,
                }),
              );
            }
            return Effect.all(lines, { concurrency: 1, discard: true });
          }),
        reading: (from, offset, length) => {
          const key = `${offset}+${length}`;
          const part = kept.get(key) ?? { start: offset, end: offset };
          kept.delete(key);
          arriving.add(part);
          return {
            arrived: (bytes) =>
              Effect.suspend(() => {
                const added = offset + bytes - part.end;
                if (added === 0) return Effect.void;
                part.end = offset + bytes;
                named = from;
                return Effect.andThen(
                  added > 0 ? network(from, added, null) : Effect.void,
                  holds(),
                );
              }),
            ended: (exit) =>
              Effect.suspend(() => {
                arriving.delete(part);
                if (Exit.isFailure(exit)) {
                  if (
                    part.end > part.start &&
                    !Cause.hasInterruptsOnly(exit.cause)
                  )
                    kept.set(key, part);
                  return holds();
                }
                const bytes = exit.value;
                const rest = bytes.byteLength - (part.end - part.start);
                named = from;
                return Effect.andThen(
                  rest > 0 ? network(from, rest, null) : Effect.void,
                  keep({ start: offset, end: offset + bytes.byteLength }),
                );
              }),
          };
        },
        served: (offset, length) =>
          keep({ start: offset, end: offset + length }),
        range: ({ offset, bytes, ms, size }) =>
          Effect.suspend(() => {
            trace.networkReads++;
            trace.networkMs += ms;
            trace.slowestReadMs = Math.max(trace.slowestReadMs, ms);
            return stage(entry, "A range came from the network", {
              place: placeOf(offset, bytes, size),
              bytes,
              readMs: ms,
            });
          }),
      };
    };

    const notify = Effect.fnUntraced(function* (
      refusal: OpenRefusal,
      attachment: AttachmentRef,
    ) {
      yield* Effect.logDebug("Open refused on Mobile").pipe(
        Effect.annotateLogs({ attachmentKey: attachment.key, ...refusal }),
      );
      const web = itemWebUrl(
        attachment.key,
        attachment.groupID,
        attachment.groupID === null ? yield* username : null,
      );
      const notice = refusalNotice(refusal, {
        web,
        cloud,
        signIn: () => {
          if (Option.isSome(entry))
            bridge.runAndForget(entry.value.activate(activeDocument.body));
        },
        open: (url) => {
          window.open(url);
        },
        runReaderAction: (action) =>
          bridge.runAndForget(runReaderAction(app, action)),
      });
      yield* notifier.show(notice);
    });

    const paperTitle = (indexedKey: string) =>
      library.reads
        .AttachmentSources({ attachmentKeys: [indexedKey], username: null })
        .pipe(
          Effect.map(({ parentItems: [paper] }) => {
            const title = paper && titleOf(paper.fields);
            return title ? markupToPlainText(title) : null;
          }),
          Effect.orElseSucceed(() => null),
        );

    const copyLink = (link: string, win: Window) =>
      reportOutcome(
        Effect.tryPromise({
          try: () => win.navigator.clipboard.writeText(link),
          catch: (cause) => CopyFailed.make({ cause }),
        }),
        {
          success: () => m.search_view_link_copied(),
          error: () => m.search_view_link_copy_failed(),
        },
      ).pipe(Effect.ignore, Effect.provideService(Notifier, notifier));

    const showPassage = Effect.fnUntraced(function* (
      place: PageTarget,
      passage: PassageText,
      missingFrom: FileSyncSourceId | null,
    ) {
      const title = yield* paperTitle(place.attachmentKey);
      const link = passageLinkOf(place, passage);
      new PassageDialog(
        app,
        { title, passage, missingFrom, link },
        (text, win) => bridge.runAndForget(copyLink(text, win)),
      ).open();
      return { kind: "passage" } satisfies OpenOutcome;
    });

    const refused = Effect.fnUntraced(function* (
      refusal: OpenRefusal,
      attachment: AttachmentRef,
      place: PageTarget | null,
    ) {
      const passage = place && passageOf(place);
      if (refusal.kind === "not-in-source" && passage)
        return yield* showPassage(place, passage, refusal.source);
      yield* notify(refusal, attachment);
      return { kind: "failed" } satisfies OpenOutcome;
    });

    const logStoreFailure = (failure: StoreFailed) =>
      Effect.logWarning(
        "The attachment store failed, so Open reads from ZotLit Cloud with no cache",
      ).pipe(Effect.annotateLogs({ error: failure }));

    const withoutStore = Effect.fnUntraced(function* (failure: StoreFailed) {
      yield* logStoreFailure(failure);
      if (
        failure.errorName !== "SecurityError" ||
        !Platform.isAndroidApp ||
        webViewNoticeShown
      )
        return;
      webViewNoticeShown = true;
      yield* notifier.show({ title: m.notice_open_mobile_update_webview() });
    });

    const openInUse = (file: FileIdentity, owner: FileOwner) =>
      Effect.acquireRelease(store.open(file, owner), () =>
        store
          .close(file)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                "Could not close an attachment file after its open",
              ).pipe(Effect.annotateLogs({ error })),
            ),
          ),
      );

    const storedOf = (
      key: string,
      onStoreFailed: (failure: StoreFailed) => Effect.Effect<void>,
    ) =>
      store.find(key).pipe(
        Effect.flatMap((found) =>
          Option.isNone(found)
            ? Effect.succeed(Option.none<StoredFile>())
            : Effect.map(
                openInUse(found.value.file, found.value.owner),
                (presence) => Option.some({ ...found.value, presence }),
              ),
        ),
        Effect.map((stored) => ({ usable: true, stored })),
        Effect.catchTag("StoreFailed", (failure) =>
          Effect.as(onStoreFailed(failure), {
            usable: false,
            stored: Option.none<StoredFile>(),
          }),
        ),
      );

    const wholeNetwork = (attachmentKey: string, shown: FileIdentity) =>
      store.find(attachmentKey).pipe(
        Effect.orElseSucceed(() => Option.none()),
        Effect.flatMap((found) =>
          Effect.fail(
            Option.exists(found, ({ file }) => !sameFile(file, shown))
              ? replacedInStore
              : readsNoRange,
          ),
        ),
      );

    const namedFile = (attachmentKey: string) =>
      library.reads
        .AttachmentFile({ attachmentKey })
        .pipe(Effect.orElseSucceed(() => null));

    const withoutFile = (
      attachmentKeys: readonly string[],
    ): Effect.Effect<ReadonlySet<string>> =>
      attachmentKeys.length === 0
        ? Effect.succeed(new Set())
        : library.reads.AttachmentsWithoutFile({ attachmentKeys }).pipe(
            Effect.map((keys) => new Set(keys)),
            Effect.orElseSucceed(() => new Set<string>()),
          );

    const throughStore = (
      file: FileIdentity,
      presence: PresenceMap,
      network: Effect.Effect<RangedSource, SourceReadFailed>,
    ) =>
      storeBackedSource({ store, file, presence, network }).pipe(
        Effect.provideService(Scope.Scope, scope),
      );

    const leavesOf = (key: string) =>
      Effect.map(workspace.leaves, (leaves) =>
        leaves.filter((leaf) => showsSourceOf(key, leaf.getViewState())),
      );

    const tabAfter = (key: string, before: ReadonlySet<WorkspaceLeaf>) =>
      Effect.map(
        leavesOf(key),
        (leaves) => leaves.find((leaf) => !before.has(leaf)) ?? null,
      );

    const tabsOpening = new Map<string, OpenEntry>();

    const tabOf = <A>(
      entry: OpenEntry,
      key: string,
      opening: () => Promise<A>,
    ) =>
      Effect.flatMap(leavesOf(key), (shown) =>
        Effect.callback<A, ReaderOpenFailed>((resume) => {
          tabsOpening.set(key, entry);
          const opened = () => {
            if (tabsOpening.get(key) === entry) tabsOpening.delete(key);
            if (bridge.closed()) return false;
            entry.tab = bridge.runSync(tabAfter(key, new Set(shown)));
            bridge.runSync(letGo(entry));
            if (entry.state.kind !== "stopped") return true;
            resume(Effect.interrupt);
            return false;
          };
          opening().then(
            (value) => {
              if (opened()) resume(Effect.succeed(value));
            },
            (cause: unknown) => {
              if (opened())
                resume(Effect.fail(ReaderOpenFailed.make({ cause })));
            },
          );
        }),
      );

    const show = Effect.fnUntraced(function* (
      {
        entry,
        target,
        attachment,
        pane,
        track,
      }: TrackedOpen & Pick<Watch, "track">,
      name: string,
      source: AttachmentSource,
    ) {
      const state = yield* connection.current;
      if (state.status !== "connected")
        return yield* refused(readerRefusal(state), attachment, null);
      const subpath = subpathOf(target);
      const reader = yield* tabOf(entry, target.attachmentKey, () =>
        state.api.openSource(
          documentSource(
            { key: target.attachmentKey, name, source },
            run,
            servedTo(entry, track, source),
          ),
          { pane, ...(subpath ? { subpath } : {}) },
        ),
      );
      if (reader === null) {
        yield* Effect.logDebug(
          "The Reader showed no view, as when its tab closes while it loads",
        ).pipe(Effect.annotateLogs({ attachmentKey: attachment.key }));
        return { kind: "failed" } satisfies OpenOutcome;
      }
      return { kind: "reader" } satisfies OpenOutcome;
    });

    const readerRefusal = (
      state: Exclude<ReaderConnectionState, { status: "connected" }>,
    ): OpenRefusal => ({
      kind: "reader",
      status: readerStatus(state, readerInstalled(app)),
    });

    const syncSoon = Effect.forkIn(Effect.ignore(library.syncNow), scope);

    const changedFile = Effect.as(syncSoon, refuse({ kind: "file-changed" }));

    /**
     * Downloads a whole source once the Reader can show it, writes it into
     * the store as it arrives and opens it from there, as a whole stored file
     * of any source opens. A file of at most `WHOLE_FILE_LIMIT` is also held
     * in memory, so that the Reader gets it when the store fails during the
     * download, whose part the store then discards. A download that is not
     * the file the replica names asks the online library for a sync.
     */
    const downloadWhole = Effect.fnUntraced(function* (
      {
        from,
        owner,
        located,
      }: {
        readonly from: FileSyncSourceId;
        readonly owner: FileOwner;
        readonly located: WholeSource;
      },
      onStoreFailed: (failure: StoreFailed) => Effect.Effect<void>,
      track: Track,
    ) {
      const state = yield* connection.current;
      if (state.status !== "connected") return refuse(readerRefusal(state));
      const held =
        located.size <= WHOLE_FILE_LIMIT ? new Uint8Array(located.size) : null;
      let heldBytes = 0;
      let storeFailure: StoreFailed | null = null;
      const teeing: AttachmentStore["Service"] = {
        ...store,
        stage: (part, offset, bytes) =>
          Effect.gen(function* () {
            yield* track.bytes(from, bytes.byteLength, located.size);
            if (held !== null) {
              held.set(bytes, offset);
              heldBytes += bytes.byteLength;
            }
            if (storeFailure !== null) return;
            const wrote = yield* Effect.result(
              store.stage(part, offset, bytes),
            );
            if (Result.isSuccess(wrote)) return;
            storeFailure = wrote.failure;
            if (held === null) return yield* wrote.failure;
          }),
      };
      const fromMemory = () =>
        held !== null && heldBytes === located.size
          ? chosen(owner.name, {
              ...located,
              download: downloadOfBytes(Effect.succeed(held)),
            })
          : null;
      yield* track.downloading(from, located.size);
      const written = yield* Effect.result(
        writeWholeFile({ store: teeing, source: located, owner, reuse: true }),
      );
      if (Result.isFailure(written)) {
        const failure = written.failure;
        if (failure._tag === "StoreFailed") {
          yield* onStoreFailed(storeFailure ?? failure);
          const memory = fromMemory();
          if (memory !== null) return memory;
          return yield* failure;
        }
        if (failure.reason === "offline")
          return refuse({ kind: "offline", source: from });
        if (failure.reason === "unreadable")
          return refuse({ kind: "unreadable-zip" });
        if (failure.reason !== "changed") return yield* failure;
        return yield* changedFile;
      }
      if (!holdsAll({ file: located, owner, presence: written.success })) {
        const failure =
          storeFailure ??
          StoreFailed.make({
            message:
              "The attachment store lacks part of a file after its download",
          });
        yield* onStoreFailed(failure);
        const memory = fromMemory();
        if (memory !== null) return memory;
        return yield* failure;
      }
      const source = yield* throughStore(
        located,
        written.success,
        wholeNetwork(owner.attachmentKey, located),
      );
      return chosen(owner.name, source);
    });

    const choose = Effect.fnUntraced(function* (
      attachment: AttachmentRef,
      indexedKey: string,
      { onStoreFailed, track }: Watch,
    ) {
      const kind = attachment.groupID === null ? "my-library" : "group";
      const resolution = yield* fileSync.resolve(kind);
      if (resolution.kind !== "source")
        return yield* cannotFail(
          "A phone offers Zotero storage, which reads each library",
          resolution,
        );
      const { source: from } = resolution;
      const later = (file: FileIdentity) =>
        counted(
          track,
          from.id,
          from.shape === "ranged"
            ? from.network(attachment.key)
            : wholeNetwork(attachment.key, file),
        );
      const fromStore = (
        file: FileIdentity,
        presence: PresenceMap,
        network: Effect.Effect<RangedSource, SourceReadFailed>,
      ) =>
        Effect.andThen(
          presence.length > 0 ? track.readsFrom("device") : Effect.void,
          throughStore(file, presence, network),
        );
      const [{ usable, stored }, named] = yield* Effect.all(
        [storedOf(attachment.key, onStoreFailed), namedFile(indexedKey)],
        { concurrency: 2 },
      );
      const current = Option.filter(stored, ({ file }) =>
        matchesLibrary(file, named),
      );
      const verified = Option.filter(current, (stored) => holdsAll(stored));
      if (Option.isSome(stored))
        yield* track.compared(
          stored.value.file.md5,
          named?.md5 ?? null,
          Option.isSome(verified) ? "stored" : "locate",
        );
      if (Option.isSome(verified)) {
        const { file, owner, presence } = verified.value;
        yield* track.chose(from.id, true);
        const source = yield* fromStore(file, presence, later(file));
        return chosen(owner.name, source);
      }
      yield* track.chose(from.id, false);
      const need = yield* from.need;
      if (
        need === null &&
        from.shape === "ranged" &&
        Option.isSome(current) &&
        !(yield* from.planEnded)
      ) {
        const { file, owner, presence } = current.value;
        const source = yield* fromStore(file, presence, later(file));
        return chosen(owner.name, source);
      }
      if (need === null) yield* track.readsFrom(from.id);
      const asked = yield* Clock.currentTimeMillis;
      const answer =
        need === null
          ? yield* from.locate(attachment)
          : ({ kind: "unavailable", reason: need } as const);
      if (need === null)
        yield* track.addressed(
          (yield* Clock.currentTimeMillis) - asked,
          answer.kind === "file" ? "file" : answer.reason.kind,
        );
      if (answer.kind === "unavailable") {
        const refusal = answered(from.id, answer.reason);
        return refusal.kind === "file-changed"
          ? yield* changedFile
          : refuse(refusal);
      }
      const located = answer.source;
      const unstored = countedSource(track, from.id, located);
      if (!usable || !matchesLibrary(located, named))
        return direct(answer.name, unstored);
      const itemKey = yield* itemKeyOf(library.reads, attachment, indexedKey);
      if (Option.isNone(itemKey)) return direct(answer.name, unstored);
      const owner = {
        attachmentKey: attachment.key,
        itemKey: itemKey.value,
        name: answer.name,
      };
      const same = Option.filter(current, ({ file }) =>
        sameFile(file, located),
      );
      const presence = Option.isSome(same)
        ? Option.some(same.value.presence)
        : yield* openInUse(located, owner).pipe(
            Effect.asSome,
            Effect.catchTag("StoreFailed", (failure) =>
              Effect.as(onStoreFailed(failure), Option.none()),
            ),
          );
      if (Option.isNone(presence)) return direct(answer.name, unstored);
      if (unstored.kind === "ranged") {
        const source = yield* fromStore(
          located,
          presence.value,
          Effect.succeed(unstored),
        );
        return chosen(answer.name, source);
      }
      return yield* downloadWhole(
        { from: from.id, owner, located: unstored },
        onStoreFailed,
        track,
      );
    });

    const tabOpened = (entry: OpenEntry) =>
      Effect.suspend(() => {
        if (entry.trace.tabMs !== null) return Effect.void;
        entry.trace.tabMs = opens.since(entry);
        return stage(entry, "The Reader opened the tab of an open");
      });

    const join = (entry: OpenEntry) =>
      Effect.gen(function* () {
        if (entry.tab !== null)
          yield* Effect.ignore(workspace.revealLeaf(entry.tab));
        yield* stage(entry, "A tap joined the open that runs", {
          tab: entry.tab !== null,
        });
      });

    const storedFileOf = (attachment: AttachmentRef, indexedKey: string) =>
      library.reads
        .AttachmentSources({ attachmentKeys: [indexedKey], username: null })
        .pipe(
          Effect.map(
            ({ attachments }) =>
              attachments.find((row) => row.indexedKey === indexedKey) ?? null,
          ),
          Effect.orElseSucceed(() => null),
          Effect.map((row) => ({
            name: storedName(row?.path ?? null, attachment.key),
            pdf:
              row === null || isPdfAttachment(row.contentType, row.path ?? ""),
          })),
        );

    const firstPdf = (itemKey: string) =>
      Effect.gen(function* () {
        const items = yield* library.reads.ItemsByIndexedKeys({
          indexedKeys: [itemKey],
        });
        const item = items.get(itemKey);
        const attachments = item
          ? yield* library.reads.AttachmentsOf({ itemIDs: [item.itemID] })
          : (yield* library.reads.AttachmentSources({
              attachmentKeys: [itemKey],
              username: null,
            })).attachments;
        const pdf = attachments.find(({ contentType, path }) =>
          isPdfAttachment(contentType, path ?? ""),
        );
        if (pdf === undefined) return null;
        return { attachmentKey: pdf.indexedKey, path: pdf.path };
      }).pipe(Effect.orElseSucceed(() => null));

    const openNow = Effect.fnUntraced(function* ({
      entry,
      target,
      attachment,
      pane,
    }: TrackedOpen) {
      const track = trackOf(entry, null);
      const choice = yield* choose(attachment, target.attachmentKey, {
        onStoreFailed: withoutStore,
        track,
      });
      if (choice.kind === "refused") {
        yield* end(entry, { kind: "failed", reason: choice.refusal.kind });
        return yield* refused(choice.refusal, attachment, entry.place);
      }
      const outcome = yield* show(
        { entry, target, attachment, pane, track },
        choice.name,
        choice.source,
      );
      if (outcome.kind !== "reader") {
        yield* end(entry, { kind: "failed", reason: "no-view" });
        return outcome;
      }
      yield* tabOpened(entry);
      yield* evictLater;
      return outcome;
    }, Effect.scoped);

    const openInTab = Effect.fnUntraced(function* (
      { entry, target, pane }: TrackedOpen,
      name: string,
      api: ReaderApi,
    ) {
      const subpath = subpathOf(target);
      const shown = yield* tabOf(entry, target.attachmentKey, () =>
        api.openPending(
          {
            key: target.attachmentKey,
            name,
            owner: ATTACHMENT_SOURCE_OWNER,
            ownerName: SOURCE_OWNER_NAME,
          },
          { pane, ...(subpath ? { subpath } : {}) },
        ),
      );
      if (!shown) {
        yield* end(entry, { kind: "failed", reason: "no-view" });
        return { kind: "failed" } satisfies OpenOutcome;
      }
      yield* tabOpened(entry);
      return { kind: "reader" } satisfies OpenOutcome;
    });

    const needOf = (attachment: AttachmentRef) =>
      Effect.flatMap(
        fileSync.resolve(attachment.groupID === null ? "my-library" : "group"),
        (resolution) =>
          resolution.kind === "source"
            ? resolution.source.need
            : Effect.succeed(null),
      );

    const showTab = Effect.fnUntraced(function* (
      entry: OpenEntry,
      target: OpenTarget,
      { tab, reader }: ShownTab,
    ) {
      yield* Effect.ignore(workspace.revealLeaf(tab));
      const subpath = subpathOf(target);
      if (subpath) yield* Effect.promise(() => reader.navigate(subpath));
      yield* stage(entry, "An open showed the tab of its PDF");
      yield* drawn(entry);
      return { kind: "reader" } satisfies OpenOutcome;
    });

    const shownFiles = new WeakMap<View, ShownFile>();

    const showNewFile = Effect.fnUntraced(function* (
      { entry, target, attachment }: TrackedOpen,
      shown: ShownTab,
      file: ShownFile,
    ) {
      const { tab } = shown;
      entry.stop = () => {};
      yield* Effect.ignore(workspace.revealLeaf(tab));
      const notice = yield* notifier.progress;
      yield* notice
        .setMessage(loadingNotice(m.notice_open_mobile_new_version()))
        .pipe(Effect.delay("200 millis"), Effect.forkScoped);
      const choice = yield* Effect.raceFirst(
        choose(attachment, target.attachmentKey, {
          onStoreFailed: withoutStore,
          track: trackOf(entry, null),
        }),
        Deferred.await(file.closed),
      );
      if (choice.kind === "refused") yield* notify(choice.refusal, attachment);
      if (choice.kind === "refused" || choice.source.md5 === file.md5)
        return yield* showTab(entry, target, shown);
      const { type, state } = tab.getViewState();
      const subpath = subpathOf(target);
      const place: unknown = subpath ? { subpath } : tab.getEphemeralState();
      entry.tab = tab;
      entry.stop = null;
      yield* Effect.promise(async () => {
        await tab.setViewState({ type: "empty" });
        await tab.setViewState({ type, state }, place);
      });
      yield* tabOpened(entry);
      return { kind: "reader" } satisfies OpenOutcome;
    }, Effect.scoped);

    const openAttachment = (
      { entry, target, pane }: Omit<TrackedOpen, "attachment">,
      name: string | null,
    ) =>
      withOutcome(
        Effect.gen(function* () {
          const attachment = parseIndexedKey(target.attachmentKey);
          if (attachment === null) {
            yield* end(entry, { kind: "failed", reason: "unknown" });
            return { kind: "unknown" } satisfies OpenOutcome;
          }
          const open = { entry, target, attachment, pane };
          const state = yield* connection.current;
          if (pane === false && state.status === "connected") {
            const tabs = yield* leavesOf(target.attachmentKey);
            entry.staleTabs = tabs.filter(
              (tab) => state.api.readerOf(tab.view) === null,
            );
            for (const tab of tabs) {
              const reader = state.api.readerOf(tab.view);
              if (reader === null) continue;
              const named = yield* namedFile(target.attachmentKey);
              const file = shownFiles.get(tab.view);
              return named && file?.md5 && named.md5 !== file.md5
                ? yield* showNewFile(open, { tab, reader }, file)
                : yield* showTab(entry, target, { tab, reader });
            }
          }
          const { place } = entry;
          const passage = place && passageOf(place);
          if (
            passage &&
            (yield* withoutFile([place.attachmentKey])).has(place.attachmentKey)
          ) {
            yield* end(entry, { kind: "failed", reason: "not-in-source" });
            return yield* showPassage(place, passage, null);
          }
          const file =
            name === null
              ? yield* storedFileOf(attachment, target.attachmentKey)
              : { name, pdf: true };
          if (!file.pdf) {
            yield* end(entry, { kind: "failed", reason: "not-pdf" });
            return yield* refused({ kind: "not-pdf" }, attachment, null);
          }
          if (
            state.status !== "connected" ||
            (yield* needOf(attachment)) !== null
          )
            return yield* openNow(open);
          return yield* openInTab(open, file.name, state.api);
        }),
        { success: () => undefined, error: openFailedNotice },
      ).pipe(
        recover(
          (cause) =>
            Effect.andThen(
              Effect.logWarning("Open failed on Mobile").pipe(
                Effect.annotateLogs({
                  attachmentKey: target.attachmentKey,
                  cause,
                }),
              ),
              end(entry, { kind: "failed", reason: "error" }),
            ),
          Effect.succeed<OpenOutcome>({ kind: "failed" }),
        ),
        Effect.onInterrupt(() => end(entry, { kind: "stop" })),
        Effect.provideService(Notifier, notifier),
        withLogCategory("attachment-open"),
      );

    const openItem = Effect.fnUntraced(function* (
      entry: OpenEntry,
      itemKey: string,
      pane: PaneType | boolean,
    ) {
      const pdf = yield* firstPdf(itemKey);
      if (pdf === null) {
        yield* notifier.show(m.notice_no_pdf_attachment());
        return yield* end(entry, { kind: "failed", reason: "no-pdf" });
      }
      const running = opens.ofAttachment(pdf.attachmentKey);
      if (running !== undefined && isRunning(running.state)) {
        for (const load of opens.allOfAttachment(pdf.attachmentKey))
          load.itemKey ??= itemKey;
        opens.step(entry, { kind: "stop" });
        return yield* join(running);
      }
      opens.link(entry, pdf.attachmentKey);
      const attachment = parseIndexedKey(pdf.attachmentKey);
      yield* openAttachment(
        {
          entry,
          target: { kind: "attachment", attachmentKey: pdf.attachmentKey },
          pane,
        },
        attachment === null ? null : storedName(pdf.path, attachment.key),
      );
    });

    const loadingTabOf = Effect.fnUntraced(function* (key: string) {
      for (const leaf of yield* leavesOf(key))
        if (!leaf.isDeferred && !(yield* showsPdf(leaf))) return leaf;
      return null;
    });

    const stopOpen = (entry: OpenEntry, by: "library-view" | "tab") => {
      if (entry.attachmentKey !== null)
        entry.tab ??= bridge.runSync(loadingTabOf(entry.attachmentKey));
      bridge.runSync(
        stage(entry, "An open was stopped", { by }).pipe(
          Effect.andThen(end(entry, { kind: "stop" })),
          Effect.andThen(letGo(entry)),
        ),
      );
      entry.stop?.();
      bridge.runAndForget(FiberMap.remove(fibers, entry.trace.openId));
    };

    const resolver: SourceResolver = {
      owner: ATTACHMENT_SOURCE_OWNER,
      stop: (key, view) => {
        const entry =
          opens.allOfAttachment(key).find(({ tab }) => tab === view.leaf) ??
          tabsOpening.get(key);
        if (entry === undefined || !isRunning(entry.state)) {
          bridge.runSync(leave(view.leaf, null));
          return;
        }
        entry.tab = view.leaf;
        stopOpen(entry, "tab");
      },
      resolve: (key, signal, progress) => {
        const attachment = parseIndexedKey(key);
        if (attachment === null)
          return Promise.reject(
            sourceRefusal("unknown", m.notice_attachment_open_failed()),
          );
        if (tabsOpening.get(key)?.state.kind === "stopped")
          return Promise.reject(stoppedRefusal());
        const running = opens.allOfAttachment(key);
        const last = opens.lastItemOf(key);
        const [other] = running;
        const restores = other
          ? other.trace.via === "restore"
          : last === undefined;
        const entry =
          running.find(({ stop }) => stop === null) ??
          opens.begin(
            { itemKey: other?.itemKey ?? last ?? null, attachmentKey: key },
            restores ? "restore" : "retry",
          );
        const tapped = entry.trace.via !== "restore";
        const stopping = new AbortController();
        entry.stop = () => stopping.abort();
        const track = trackOf(entry, progress ?? null);
        const answer = Effect.gen(function* () {
          if (tabsOpening.get(key) === entry) yield* tabOpened(entry);
          const choice = yield* choose(attachment, key, {
            onStoreFailed: tapped ? withoutStore : logStoreFailure,
            track,
          }).pipe(
            Effect.scoped,
            Effect.tapError((error) =>
              Effect.gen(function* () {
                yield* Effect.logWarning("Restore failed on Mobile").pipe(
                  Effect.annotateLogs({ error }),
                );
                if (tapped) yield* notifier.show(openFailedNotice(error));
                yield* end(entry, { kind: "failed", reason: "error" });
              }),
            ),
            Effect.mapError((error) =>
              sourceRefusal("failed", openFailedNotice(error)),
            ),
          );
          if (choice.kind === "refused") {
            // Closing the tab interrupts this read, so the rest must be uninterruptible. The tab closes first, so that the passage opens over the view below it.
            yield* end(entry, {
              kind: "failed",
              reason: choice.refusal.kind,
            }).pipe(
              Effect.andThen(
                tapped
                  ? refused(choice.refusal, attachment, entry.place)
                  : Effect.void,
              ),
              Effect.uninterruptible,
            );
            return yield* Effect.fail(
              sourceRefusal(
                choice.refusal.kind,
                refusalNotice(choice.refusal, NO_ACTIONS).title,
              ),
            );
          }
          yield* evictLater;
          return documentSource(
            { key, name: choice.name, source: choice.source },
            run,
            servedTo(entry, track, choice.source),
          );
        });
        return run(
          (entry.trace.via === "retry"
            ? stage(entry, "A tab asked for its PDF again")
            : Effect.void
          ).pipe(
            Effect.andThen(answer),
            Effect.onInterrupt(() =>
              Effect.suspend(() =>
                isRunning(entry.state)
                  ? Effect.andThen(
                      stage(entry, "An open was stopped", { by: "tab" }),
                      end(entry, { kind: "stop" }),
                    )
                  : Effect.void,
              ),
            ),
            withLogCategory("attachment-open"),
          ),
          AbortSignal.any([signal, stopping.signal]),
        ).catch((error: unknown) => {
          if (stopping.signal.aborted) throw stoppedRefusal();
          throw error;
        });
      },
    };

    const extension: ReaderExtension = {
      id: "zotlit-open-progress",
      attachSource: ({ reader, host }) => {
        if (host.source.owner !== ATTACHMENT_SOURCE_OWNER) return;
        const leaf = host.view?.leaf ?? null;
        const running = opens.allOfAttachment(host.source.key);
        const entry =
          running.find(({ tab }) => leaf !== null && tab === leaf) ??
          running.find(
            ({ tab, md5 }) => md5 !== null && (tab === null || leaf === null),
          );
        if (entry === undefined) return;
        const closed = Deferred.makeUnsafe<never>();
        if (host.view !== null)
          shownFiles.set(host.view, { md5: entry.md5, closed });
        if (
          host.view !== null &&
          (entry.trace.via === "restore" || entry.trace.via === "retry")
        )
          entry.tab ??= host.view.leaf;
        const stops = [
          reader.on("page-rendered", () => bridge.runSync(drawn(entry))),
          reader.on("waiting", () => bridge.runSync(waits(entry))),
          reader.state.subscribe(({ status }) => {
            if (status === "password") bridge.runSync(drawn(entry));
            if (status === "failed")
              bridge.runSync(
                end(entry, { kind: "failed", reason: "unreadable" }),
              );
          }),
        ];
        return {
          [Symbol.dispose]: () => {
            for (const stop of stops) stop();
            if (host.view !== null) shownFiles.delete(host.view);
            Deferred.doneUnsafe(closed, Effect.interrupt);
            bridge.runSync(end(entry, { kind: "stop" }));
          },
        };
      },
    };

    yield* whileConnected(connection, scope, (api) =>
      Effect.acquireRelease(
        Effect.sync(() => [
          api.addSourceResolver(resolver),
          api.addExtension(extension),
        ]),
        (removes) =>
          Effect.sync(() => {
            for (const remove of removes) remove();
          }),
      ),
    );

    const mobileOpens: MobileOpensShape = {
      opens,
      openItem: (itemKey, pane) => {
        const running = opens.ofItem(itemKey);
        if (running !== undefined && isRunning(running.state)) {
          bridge.runAndForget(join(running));
          return;
        }
        const entry = opens.begin(
          {
            itemKey,
            attachmentKey: null,
            origin: bridge.runSync(workspace.activeLeaf),
          },
          "item",
        );
        bridge.runAndForget(
          stage(entry, "An open of the PDF of a paper was asked").pipe(
            Effect.andThen(
              FiberMap.run(
                fibers,
                entry.trace.openId,
                openItem(entry, itemKey, pane),
              ),
            ),
          ),
        );
      },
      stop: (itemKey) => {
        for (const entry of opens.allOfItem(itemKey))
          stopOpen(entry, "library-view");
      },
    };

    const opener = TargetOpener.of({
      open: Effect.fn("TargetOpener.open")(function* (
        target: OpenTarget,
        pane: PaneType | boolean,
      ) {
        const running = opens.ofAttachment(target.attachmentKey);
        if (running !== undefined && isRunning(running.state)) {
          yield* join(running);
          return { kind: "reader" } satisfies OpenOutcome;
        }
        const entry = opens.begin(
          {
            itemKey: null,
            attachmentKey: target.attachmentKey,
            origin: yield* workspace.activeLeaf,
            place: target.kind === "page" ? target : null,
          },
          "target",
        );
        yield* stage(entry, "An open of an attachment was asked");
        const fiber = yield* FiberMap.run(
          fibers,
          entry.trace.openId,
          openAttachment({ entry, target, pane }, null),
        );
        return yield* Fiber.join(fiber);
      }),
      follow: Effect.fn("TargetOpener.follow")((url, pane) =>
        Effect.sync(() => {
          const target = parsePassageUri(url);
          return target && opener.open(target, pane);
        }),
      ),
      withoutFile,
    });
    return Context.make(TargetOpener, opener).pipe(
      Context.add(MobileOpens, MobileOpens.of(mobileOpens)),
    );
  }),
);
