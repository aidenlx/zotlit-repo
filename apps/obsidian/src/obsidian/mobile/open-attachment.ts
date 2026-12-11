import type { Duration } from "effect";
import {
  Effect,
  FiberHandle,
  Layer,
  Option,
  Result,
  Schema,
  Scope,
} from "effect";
import type { PaneType, WorkspaceLeaf } from "obsidian";
import { Platform } from "obsidian";

import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type {
  OpenOutcome,
  OpenTarget,
} from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { ReaderOpenFailed } from "@zotlit/annotations/obsidian/pdf-reader/service.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  ReaderConnection,
  whileConnected,
} from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import type { ReaderStatus } from "@zotlit/annotations/obsidian/reader-connection/status.ts";
import {
  readerInstalled,
  readerStatus,
  readerStatusCopy,
} from "@zotlit/annotations/obsidian/reader-connection/status.ts";
import { PRICING_URL } from "@zotlit/cloud-contract";
import { formatAnnotationSubpath, itemWebUrl } from "@zotlit/db";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier, withOutcome } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  FileSyncSourceId,
  LibraryKind,
  SourceNeed,
  SourceReason,
} from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { writeWholeFile } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import { storeBackedSource } from "@zotlit/plugin-services/core/attachment-file/stored-source.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { FileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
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
  collectWhole,
  downloadOfBytes,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import type {
  FileOwner,
  PresenceMap,
  StoredAttachment,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import {
  AttachmentStore,
  isOutOfSpace,
  missingRanges,
  StoreFailed,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

const openFailedNotice = (error: unknown) =>
  isOutOfSpace(error)
    ? m.notice_attachment_open_device_full()
    : m.notice_attachment_open_failed();

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type DocumentSource = Parameters<ReaderApi["openSource"]>[0];
type SourceResolver = Parameters<ReaderApi["addSourceResolver"]>[0];

export const SOURCE_OWNER = "zotlit-attachment";
const SOURCE_OWNER_NAME = "ZotLit";

const decodeSourceViewState = Schema.decodeUnknownOption(
  Schema.Struct({
    source: Schema.Struct({
      owner: Schema.Literal(SOURCE_OWNER),
      key: Schema.String,
    }),
  }),
);

/**
 * How long after the last open eviction waits. The store serves one call at a
 * time, and the first count after a start reads every stored file (about
 * 0.4 s for 500 files in desktop Chromium), so it waits until the first pages
 * of the open have been read.
 */
export const EVICT_AFTER_OPEN: Duration.Input = "3 seconds";

/**
 * The attachments that a source view of ZotLit names in its view state, in
 * every tab, also one that has not loaded yet: eviction leaves their files.
 */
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
 * | `no-cloud` | The build offers no source; no step of the user helps. |
 * | `group-library` | The build cannot offer the source of the library; signing in would not help. |
 * | the need of the source | A sign-in, the API key of the online library, or the WebDAV address, user name and password. |
 * | the answer of the source | Offline, no plan, no file, a web snapshot, a file over the limit, a key with no file access, a pause. |
 * | `reader` | A free step, worth it only once the source holds the file. |
 * | `file-changed` | The download differs from the file that the replica names. |
 *
 * `not-in-source` and `offline` name the source that answered.
 */
export type OpenRefusal =
  | { readonly kind: "no-cloud" }
  | { readonly kind: "group-library" }
  | SourceNeed
  | {
      readonly kind: "not-in-source" | "offline";
      readonly source: FileSyncSourceId;
    }
  | Exclude<
      FileUnavailableReason,
      { readonly kind: "not-in-source" | "offline" | "group-library" }
    >
  | { readonly kind: "file-changed" }
  | {
      readonly kind: "reader";
      readonly status: Exclude<ReaderStatus, "connected">;
    };

export interface RefusalActions {
  /** The zotero.org page of the attachment, when the library has one. */
  readonly web: string | null;
  /** The build has ZotLit Cloud, so a notice may name it. */
  readonly cloud: boolean;
  readonly signIn: () => void;
  readonly open: (url: string) => void;
}

/** The page of zotero.org where a user sets what a key may read. */
export const ZOTERO_KEYS_URL = "https://www.zotero.org/settings/keys";

const MIB = 1024 * 1024;
const GB = 1_000_000_000;

function overSizeTitle({
  size,
  limit,
}: Extract<OpenRefusal, { readonly kind: "over-size-limit" }>): string {
  if (size === null) return m.notice_open_mobile_size_unknown();
  return limit >= GB
    ? m.notice_open_mobile_over_file_limit({ limit: Math.round(limit / GB) })
    : m.notice_open_mobile_over_size({ limit: Math.round(limit / MIB) });
}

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

const NOT_IN_SOURCE: Record<FileSyncSourceId, () => string> = {
  "zotero-storage": () => m.notice_open_mobile_not_in_zotero_storage(),
  "zotlit-cloud": () => m.notice_open_mobile_not_in_cloud(),
  webdav: () => m.notice_open_mobile_not_on_webdav(),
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
    case "group-library":
      return { title: m.notice_open_mobile_group_library(), actions: onZotero };
    case "not-in-source":
      return {
        title: NOT_IN_SOURCE[refusal.source](),
        actions: onZotero,
      };
    case "over-size-limit":
      return {
        title: overSizeTitle(refusal),
        ...(actions.cloud && {
          lines: [m.notice_open_mobile_over_size_cloud()],
        }),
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
      return { title: m.notice_open_mobile_no_api_key(), actions: onZotero };
    case "rate-limited":
      return { title: m.notice_open_mobile_rate_limited() };
    case "file-changed":
      return { title: m.notice_open_mobile_file_changed() };
    case "several-files":
      return { title: m.notice_open_mobile_several_files(), actions: onZotero };
    case "no-cloud":
      return { title: m.notice_open_mobile_unsupported(), actions: onZotero };
    case "plan-required":
      return {
        title: m.notice_open_mobile_plan_required(),
        actions: [
          {
            label: m.notice_open_mobile_plans_action(),
            run: () => actions.open(PRICING_URL),
          },
        ],
      };
    case "signed-out":
      return {
        title: m.notice_open_mobile_signed_out(),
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
        ...(actions.cloud && {
          lines: [m.notice_open_mobile_over_size_cloud()],
        }),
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
            : [{ label: action.label, run: () => actions.open(action.url) }],
      };
    }
  }
}

const documentSource = (
  {
    key,
    name,
    source,
  }: { key: string; name: string; source: AttachmentSource },
  run: <A, E>(effect: Effect.Effect<A, E>, signal: AbortSignal) => Promise<A>,
): DocumentSource => {
  const named = {
    key,
    name,
    owner: SOURCE_OWNER,
    ownerName: SOURCE_OWNER_NAME,
  };
  return source.kind === "ranged"
    ? {
        kind: "ranged",
        ...named,
        size: source.size,
        read: (offset, length, signal) =>
          run(source.read(offset, length), signal),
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

/**
 * The source that Open shows for an attachment, or why it shows none. The
 * reason in `tellAfter` says why the part that is not stored does not load.
 */
type Choice =
  | { readonly kind: "refused"; readonly refusal: OpenRefusal }
  | {
      readonly kind: "chosen";
      readonly name: string;
      readonly source: AttachmentSource;
      readonly tellAfter: OpenRefusal | null;
    };

const refuse = (refusal: OpenRefusal): Choice => ({ kind: "refused", refusal });

const chosen = (
  name: string,
  source: AttachmentSource,
  tellAfter: OpenRefusal | null = null,
): Choice => ({ kind: "chosen", name, source, tellAfter });

const direct = (name: string, located: AttachmentSource): Choice =>
  located.kind === "whole" && located.size > WHOLE_FILE_LIMIT
    ? refuse({
        kind: "over-size-limit",
        size: located.size,
        limit: WHOLE_FILE_LIMIT,
      })
    : chosen(name, located);

/** The refusal of a library that no source of the build reads. */
const unoffered = (
  library: LibraryKind,
  resolution: "unregistered" | "no-source",
): OpenRefusal =>
  resolution === "unregistered" && library === "group"
    ? { kind: "group-library" }
    : { kind: "no-cloud" };

const readsNoRange = SourceReadFailed.make({
  reason: "failed",
  message: "A whole source reads no range.",
});

const sourceRefusal = (reason: string, message: string) =>
  Object.assign(new Error(message), { reason });

/** The refusal of a source's need or answer, with the source it names. */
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
};

interface OpenRequest {
  readonly target: OpenTarget;
  readonly attachment: {
    readonly key: string;
    readonly groupID: number | null;
  };
  readonly pane: PaneType | boolean;
}

/**
 * The top-level item of the attachment as the replica names it: its parent,
 * or the attachment itself when it stands alone. `None` when the replica
 * cannot tell, so Open stores nothing that eviction could read as not kept.
 */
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
        if (found.parentItemID === null) return Option.some(attachment.key);
        return Option.fromNullishOr(
          parentItems.find(({ itemID }) => itemID === found.parentItemID)?.key,
        );
      }),
      Effect.orElseSucceed(() => Option.none<string>()),
    );

const subpathOf = (target: OpenTarget) =>
  target.kind === "annotation"
    ? formatAnnotationSubpath({
        page: target.pageIndex === null ? null : target.pageIndex + 1,
        annotation: target.annotationKey,
      })
    : "";

export const layerMobileTargetOpener = Layer.effect(
  TargetOpener,
  Effect.gen(function* () {
    const notifier = yield* Notifier;
    const library = yield* LibrarySource;
    const connection = yield* ReaderConnection;
    const entry = yield* AccountEntry;
    const fileSync = yield* FileSync;
    const cloud = fileSync.offered.some(({ id }) => id === "zotlit-cloud");
    const app = yield* ObsidianApp;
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

    const notify = Effect.fnUntraced(function* (
      refusal: OpenRefusal,
      attachment: { key: string; groupID: number | null },
    ) {
      yield* Effect.logDebug("Open refused on Mobile").pipe(
        Effect.annotateLogs({ attachmentKey: attachment.key, ...refusal }),
      );
      const web = itemWebUrl(
        attachment.key,
        attachment.groupID,
        attachment.groupID === null ? yield* username : null,
      );
      yield* notifier.show(
        refusalNotice(refusal, {
          web,
          cloud,
          signIn: () => {
            if (Option.isSome(entry))
              bridge.runAndForget(entry.value.activate(activeDocument.body));
          },
          open: (url) => {
            window.open(url);
          },
        }),
      );
    });

    const refused = (
      refusal: OpenRefusal,
      attachment: { key: string; groupID: number | null },
    ) =>
      Effect.as(notify(refusal, attachment), {
        kind: "failed",
      } satisfies OpenOutcome);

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

    /**
     * Opens `file` in the store for this open. It stays in use, so no eviction
     * removes it, until the open ends: the Reader shows its tab, whose state
     * names it from then on, or the open fails.
     */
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

    const throughStore = (
      file: FileIdentity,
      presence: PresenceMap,
      network: Effect.Effect<RangedSource, SourceReadFailed>,
    ) =>
      storeBackedSource({ store, file, presence, network }).pipe(
        Effect.provideService(Scope.Scope, scope),
      );

    const show = Effect.fnUntraced(function* (
      { target, attachment, pane }: OpenRequest,
      name: string,
      source: AttachmentSource,
    ) {
      const state = yield* connection.current;
      if (state.status !== "connected")
        return yield* refused(readerRefusal(state), attachment);
      const subpath = subpathOf(target);
      const reader = yield* Effect.tryPromise({
        try: () =>
          state.api.openSource(
            documentSource({ key: target.attachmentKey, name, source }, run),
            { pane, ...(subpath ? { subpath } : {}) },
          ),
        catch: (cause) => ReaderOpenFailed.make({ cause }),
      });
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

    const changedFile = Effect.as(
      Effect.forkIn(Effect.ignore(library.syncNow), scope),
      refuse({ kind: "file-changed" }),
    );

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
      const written = yield* Effect.result(
        writeWholeFile({ store: teeing, source: located, owner }),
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
        Effect.fail(readsNoRange),
      );
      return chosen(owner.name, source);
    });

    const choose = Effect.fnUntraced(function* (
      attachment: { readonly key: string; readonly groupID: number | null },
      indexedKey: string,
      onStoreFailed: (failure: StoreFailed) => Effect.Effect<void>,
    ) {
      const kind = attachment.groupID === null ? "my-library" : "group";
      const resolution = yield* fileSync.resolve(kind);
      if (resolution.kind !== "source")
        return refuse(unoffered(kind, resolution.kind));
      const { source: from } = resolution;
      const later =
        from.shape === "ranged"
          ? from.network(attachment.key)
          : Effect.fail(readsNoRange);
      const { usable, stored } = yield* storedOf(attachment.key, onStoreFailed);
      if (Option.isSome(stored) && holdsAll(stored.value)) {
        const { file, owner, presence } = stored.value;
        const source = yield* throughStore(file, presence, later);
        return chosen(owner.name, source);
      }
      const need = yield* from.need;
      const answer =
        need === null
          ? yield* from.locate(attachment)
          : ({ kind: "unavailable", reason: need } as const);
      if (answer.kind === "unavailable") {
        const refusal = answered(from.id, answer.reason);
        if (refusal.kind === "file-changed") return yield* changedFile;
        if (Option.isNone(stored)) return refuse(refusal);
        const { file, owner, presence } = stored.value;
        const source = yield* throughStore(file, presence, later);
        return chosen(owner.name, source, refusal);
      }
      const located = answer.source;
      const same = Option.filter(stored, ({ file }) => sameFile(file, located));
      if (located.kind === "ranged" && Option.isSome(same)) {
        const { file, owner, presence } = same.value;
        const source = yield* throughStore(
          file,
          presence,
          Effect.succeed(located),
        );
        return chosen(owner.name, source);
      }
      if (Option.isSome(stored) && Option.isNone(same))
        yield* store
          .drop(stored.value.file)
          .pipe(
            Effect.catchTag("StoreFailed", (failure) => onStoreFailed(failure)),
          );
      if (!usable) return direct(answer.name, located);
      const itemKey = yield* itemKeyOf(library.reads, attachment, indexedKey);
      if (Option.isNone(itemKey)) return direct(answer.name, located);
      const owner = {
        attachmentKey: attachment.key,
        itemKey: itemKey.value,
        name: answer.name,
      };
      const presence = Option.isSome(same)
        ? Option.some(same.value.presence)
        : yield* openInUse(located, owner).pipe(
            Effect.asSome,
            Effect.catchTag("StoreFailed", (failure) =>
              Effect.as(onStoreFailed(failure), Option.none()),
            ),
          );
      if (Option.isNone(presence)) return direct(answer.name, located);
      if (located.kind === "ranged") {
        const source = yield* throughStore(
          located,
          presence.value,
          Effect.succeed(located),
        );
        return chosen(answer.name, source);
      }
      return yield* downloadWhole(
        { from: from.id, owner, located },
        onStoreFailed,
      );
    });

    const open = Effect.fnUntraced(function* (
      target: OpenTarget,
      pane: PaneType | boolean,
    ) {
      const attachment = parseIndexedKey(target.attachmentKey);
      if (attachment === null) return { kind: "unknown" } satisfies OpenOutcome;
      const choice = yield* choose(
        attachment,
        target.attachmentKey,
        withoutStore,
      );
      if (choice.kind === "refused")
        return yield* refused(choice.refusal, attachment);
      const outcome = yield* show(
        { target, attachment, pane },
        choice.name,
        choice.source,
      );
      if (choice.tellAfter !== null && outcome.kind === "reader")
        yield* notify(choice.tellAfter, attachment);
      if (outcome.kind === "reader") yield* evictLater;
      return outcome;
    }, Effect.scoped);

    const resolver: SourceResolver = {
      owner: SOURCE_OWNER,
      resolve: (key, signal) => {
        const attachment = parseIndexedKey(key);
        if (attachment === null)
          return Promise.reject(
            sourceRefusal("unknown", m.notice_attachment_open_failed()),
          );
        return run(
          choose(attachment, key, logStoreFailure).pipe(
            Effect.scoped,
            Effect.tapError((error) =>
              Effect.logWarning("Restore failed on Mobile").pipe(
                Effect.annotateLogs({ error }),
              ),
            ),
            Effect.mapError((error) =>
              sourceRefusal("failed", openFailedNotice(error)),
            ),
            Effect.flatMap((choice) =>
              choice.kind === "refused"
                ? Effect.fail(
                    sourceRefusal(
                      choice.refusal.kind,
                      refusalNotice(choice.refusal, NO_ACTIONS).title,
                    ),
                  )
                : Effect.succeed(
                    documentSource(
                      { key, name: choice.name, source: choice.source },
                      run,
                    ),
                  ),
            ),
            withLogCategory("attachment-open"),
          ),
          signal,
        );
      },
    };
    yield* whileConnected(connection, scope, (api) =>
      Effect.acquireRelease(
        Effect.sync(() => api.addSourceResolver(resolver)),
        (remove) => Effect.sync(remove),
      ),
    );

    return TargetOpener.of({
      open: Effect.fn("TargetOpener.open")(
        (target: OpenTarget, pane: PaneType | boolean) =>
          withOutcome(open(target, pane), {
            success: () => undefined,
            error: openFailedNotice,
          }).pipe(
            recover(
              (cause) =>
                Effect.logWarning("Open failed on Mobile").pipe(
                  Effect.annotateLogs({
                    attachmentKey: target.attachmentKey,
                    cause,
                  }),
                ),
              Effect.succeed<OpenOutcome>({ kind: "failed" }),
            ),
            Effect.provideService(Notifier, notifier),
            withLogCategory("attachment-open"),
          ),
      ),
      follow: Effect.fn("TargetOpener.follow")(() => Effect.succeed(null)),
    });
  }),
);
