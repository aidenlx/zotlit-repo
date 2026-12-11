import { expect } from "@effect/vitest";
import { Context, Effect, Layer, Option, PubSub, Queue, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { App } from "obsidian";
import type { AccountApiFailed } from "@zotlit/account/core/api.ts";
import { layerFileHttpClient } from "@zotlit/account/core/file-source.ts";
import type { FileLocation } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import type { Attachment, AttachmentFile, Item } from "@zotlit/db";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { MemoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import { memoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import type { FileSyncSource } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { layerFileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { layerWebDavAccount } from "@zotlit/plugin-services/obsidian/attachment-file/webdav-account.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { makeFileStore } from "@zotlit/plugin-services/worker/attachment-file/file-store.ts";
import { Md5 } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { AttachmentStore } from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { mobileFileSources } from "#obsidian/mobile/file-sync.ts";
import type { KeepOnDeviceShape, KeepStatus } from "#obsidian/mobile/keep-on-device.ts";
import { KeepOnDevice, keepEntries, layerKeepOnDevice } from "#obsidian/mobile/keep-on-device.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import type { SourceFile } from "./file-sources.ts";

export const ITEM = "PRNT2345";
export const FIRST = "ATTA2345";
export const LATER = "ATTB2345";
export const THIRD = "ATTC2345";
export const NEW_FIRST = "ATTN2345";
export const ITEM_ID = 7;

export const bytesOf = (size: number, seed: number) =>
  Uint8Array.from({ length: size }, (_, i) => (i * seed + 1) & 255);

export const FILES: Record<string, { bytes: Uint8Array; md5: Md5 }> = {
  [FIRST]: {
    bytes: bytesOf(40, 3),
    md5: Schema.decodeSync(Md5)("a".repeat(32)),
  },
  [LATER]: {
    bytes: bytesOf(24, 7),
    md5: Schema.decodeSync(Md5)("b".repeat(32)),
  },
  [THIRD]: {
    bytes: bytesOf(56, 11),
    md5: Schema.decodeSync(Md5)("d".repeat(32)),
  },
  /** FIRST as ZotLit Cloud holds it after it changed: another R2 object. */
  [NEW_FIRST]: {
    bytes: bytesOf(48, 13),
    md5: Schema.decodeSync(Md5)("e".repeat(32)),
  },
};

/** The file of `key` in `FILES`, as a source names it. */
export const fileOf = (key: string): SourceFile => ({
  md5: FILES[key]!.md5,
  bytes: FILES[key]!.bytes,
  name: `${key}.pdf`,
});


export const located = (key: string): FileLocation => ({
  kind: "located",
  file: {
    url: `https://r2.test/raw/${key}`,
    expiresAt: Number.MAX_SAFE_INTEGER,
    size: FILES[key]!.bytes.byteLength,
    md5: FILES[key]!.md5,
    name: `${key}.pdf`,
  },
});

export const pdf = (key: string, extra: Partial<Attachment> = {}) =>
  stubService<Attachment>("Attachment", {
    key,
    indexedKey: key,
    linkMode: 0,
    contentType: "application/pdf",
    path: `storage:${key}.pdf`,
    ...extra,
  });

export interface Stand {
  readonly folder?: MemoryStoreFolder;
  readonly device?: MemoryDeviceStorage;
  readonly cloud?: boolean;
  readonly locate?: (
    key: string,
  ) => Effect.Effect<FileLocation, AccountApiFailed>;
  /** Sources that the build offers besides those of a Mobile build. */
  readonly sources?: readonly FileSyncSource[];
  /** The store that Keep gets, made from the store over the folder. */
  readonly store?: (
    store: AttachmentStore["Service"],
  ) => AttachmentStore["Service"];
}

export interface KeepLibrary {
  readonly items: Map<string, number>;
  readonly attachments: Map<number, Attachment[]>;
  /** The md5 and mtime that the replica names, by indexed key. */
  readonly files: Map<string, AttachmentFile>;
  /** How many reads of an attachment's file the replica answered. */
  fileReads: number;
}

export const keepWith = Effect.fnUntraced(function* (stand: Stand = {}) {
  const notifier = testNotifier();
  const shown = yield* Queue.unbounded<void>();
  const folder = stand.folder ?? memoryStoreFolder();
  const store = yield* makeFileStore(folder);
  const device = stand.device ?? new MemoryDeviceStorage();
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  const library: KeepLibrary = {
    items: new Map([[ITEM, ITEM_ID]]),
    attachments: new Map<number, Attachment[]>([[ITEM_ID, [pdf(FIRST)]]]),
    files: new Map(),
    fileReads: 0,
  };
  const account = {
    plan: "active" as AccountPlanState,
    locates: [] as string[],
  };
  const workspace = new MemoryWorkspace();
  type Reads = ZoteroReads["Service"]["reads"];
  const context = yield* Layer.build(
    layerKeepOnDevice({
      rangeBytes: 8,
      concurrentRanges: 2,
      quiet: "5 millis",
    }).pipe(
      Layer.provide(
        layerFileSync(
          Effect.map(mobileFileSources, (sources) => [
            ...sources.filter(
              ({ id }) =>
                !(stand.sources ?? []).some((other) => other.id === id),
            ),
            ...(stand.sources ?? []),
          ]),
          Effect.succeed("zotlit-cloud" as const),
        ).pipe(
          Layer.provide(layerFileHttpClient),
          Layer.provide(
            layerWebDavAccount.pipe(
              Layer.provide(
                Layer.succeed(
                  ObsidianApp,
                  stubService<App>("App", {
                    secretStorage: stubService<App["secretStorage"]>(
                      "SecretStorage",
                      { getSecret: () => null },
                    ),
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
      Layer.provide([
        Layer.effect(
          Notifier,
          Effect.gen(function* () {
            const service = yield* Notifier;
            return Notifier.of({
              ...service,
              show: (message, options) =>
                service
                  .show(message, options)
                  .pipe(Effect.tap(Queue.offer(shown, undefined))),
            });
          }),
        ).pipe(Layer.provide(notifier.layer)),
        Layer.succeed(AttachmentStore, stand.store?.(store) ?? store),
        layerDeviceStorageFrom(device),
        layerWorkspaceFrom(workspace),
        Layer.succeed(
          ZoteroReads,
          stubService<ZoteroReads["Service"]>("ZoteroReads", {
            events: Stream.fromPubSub(events),
            changes: Stream.never,
            reads: stubService<Reads>("ZoteroReadsApi", {
              ItemsByIndexedKeys: (({ indexedKeys }) =>
                Effect.succeed(
                  new Map(
                    indexedKeys.flatMap((key) => {
                      const itemID = library.items.get(key);
                      return itemID === undefined
                        ? []
                        : [[key, stubService<Item>("Item", { itemID })]];
                    }),
                  ),
                )) as Reads["ItemsByIndexedKeys"],
              AttachmentsAt: (({ itemID }) =>
                Effect.succeed(
                  library.attachments.get(itemID) ?? [],
                )) as Reads["AttachmentsAt"],
              AttachmentFile: (({ attachmentKey }) =>
                Effect.sync(() => {
                  library.fileReads++;
                  return library.files.get(attachmentKey) ?? null;
                })) as Reads["AttachmentFile"],
            }),
          }),
        ),
        Layer.succeed(
          CloudFiles,
          CloudFiles.of(
            stand.cloud === false
              ? Option.none()
              : Option.some({
                  locate: (key: string) =>
                    Effect.suspend(() => {
                      account.locates.push(key);
                      return (
                        stand.locate?.(key) ?? Effect.succeed(located(key))
                      );
                    }),
                }),
          ),
        ),
        Layer.succeed(
          AccountPlan,
          AccountPlan.of(
            Option.some({ current: Effect.sync(() => account.plan) }),
          ),
        ),
        Layer.succeed(AccountEntry, AccountEntry.of(Option.none())),
        Layer.succeed(
          LibrarySource,
          stubService<LibrarySource["Service"]>("LibrarySource", {
            webApi: Effect.succeed(null),
          }),
        ),
      ]),
    ),
  );
  const keep = Context.get(context, KeepOnDevice);
  // The start trigger: its fill runs here, before the test acts.
  if (Option.isSome(keep)) yield* fireTriggers;
  return {
    keep,
    store,
    folder,
    device,
    events,
    library,
    account,
    notifier,
    shown,
    workspace,
  };
});

/**
 * One step of a wait for work whose end the test cannot name: the fake R2
 * answers on the real event loop. The TestClock stays where it is, so no
 * trigger of a fill fires until the test calls `fireTriggers`.
 */
const pause = TestClock.withLive(Effect.sleep("2 millis"));

/** A wait that polls ran out; `cause` is the last error of its check. */
class StillWaiting extends Schema.TaggedError<
  StillWaiting,
  { readonly brand: unique symbol }
>()("StillWaiting", {
  cause: Schema.Defect(),
}) {}

/**
 * Polls until `check` passes, at most 400 steps, for work that offers no
 * signal; fails the case with the last error of `check`.
 */
export const until = (check: () => void) =>
  Effect.try({
    try: check,
    catch: (cause) => StillWaiting.make({ cause }),
  }).pipe(
    Effect.tapError(() => pause),
    Effect.retry({ times: 400 }),
  );

/**
 * Fires the triggers of a fill that wait: waits until a trigger holds its
 * quiet time on the TestClock, then moves the clock past it, so the fill
 * runs.
 */
export const fireTriggers = TestClock.testClockWith((clock) =>
  Effect.gen(function* () {
    yield* until(() =>
      expect(
        clock.stateUnsafe().sleeps.length,
        "a trigger of a fill waits",
      ).toBeGreaterThan(0),
    );
    yield* clock.adjust("5 millis");
  }),
);

export const someKeep = (keep: Option.Option<KeepOnDeviceShape>) =>
  Option.getOrThrowWith(keep, () => new Error("KeepOnDevice is None"));

/** Waits on the changes of Keep until the status of `itemKey` meets `ready`. */
export const statusWhen = (
  keep: KeepOnDeviceShape,
  ready: (status: KeepStatus) => boolean,
  itemKey = ITEM,
) =>
  keep.changes.pipe(
    Stream.mapEffect(() => keep.status(itemKey)),
    Stream.filter((status) => ready(status)),
    Stream.runHead,
    Effect.asVoid,
  );

export const settled = (keep: KeepOnDeviceShape, itemKey = ITEM) =>
  statusWhen(
    keep,
    (status) =>
      !status.kept ||
      (status.download !== null && status.download.state !== "running"),
    itemKey,
  );

export const isDone =
  (files: number) =>
  (status: KeepStatus): boolean =>
    status.kept &&
    status.download?.state === "done" &&
    status.download.files === files;

/**
 * Keeps `itemKey` and waits until the keep ends: Keep shows the notice of its
 * download, then its outcome.
 */
export const keepToEnd = Effect.fnUntraced(function* (
  t: {
    readonly keep: Option.Option<KeepOnDeviceShape>;
    readonly notifier: ReturnType<typeof testNotifier>;
    readonly shown: Queue.Queue<void>;
  },
  itemKey: string = ITEM,
) {
  const before = t.notifier.notices.length;
  yield* someKeep(t.keep).keep(itemKey);
  yield* noticesShown(t, before + 2);
});

/** Waits until Keep has shown `count` notices. */
export const noticesShown = Effect.fnUntraced(function* (
  t: {
    readonly notifier: ReturnType<typeof testNotifier>;
    readonly shown: Queue.Queue<void>;
  },
  count: number,
) {
  while (t.notifier.notices.length < count) yield* Queue.take(t.shown);
});

/** Waits until the latest notice that Keep showed is titled `title`. */
export const noticeShown = Effect.fnUntraced(function* (
  t: {
    readonly notifier: ReturnType<typeof testNotifier>;
    readonly shown: Queue.Queue<void>;
  },
  title: string,
) {
  while (titles(t.notifier).at(-1) !== title) yield* Queue.take(t.shown);
});

export const titles = (notifier: ReturnType<typeof testNotifier>) =>
  notifier.notices.map(
    ({ messages }) => noticeText(messages.at(-1)!).split("\n")[0],
  );

/** The rows of the menu of an item, as Keep answers its status. */
export const rowsOf = (keep: KeepOnDeviceShape, itemKey = ITEM) =>
  Effect.map(keep.status(itemKey), (status) => keepEntries(status));

export const KEEP_ROW = {
  title: m.keep_menu_keep(),
  icon: "arrow-down-to-line",
  checked: false,
  action: "keep",
};
export const KEPT_ROW = { ...KEEP_ROW, checked: true, action: "release" };
export const RETRY_ROW = {
  title: m.keep_menu_retry(),
  icon: "rotate-ccw",
  checked: null,
  action: "keep",
};
export const stopRow = (percent: number) => ({
  title: m.keep_menu_stop({ percent }),
  icon: "circle-stop",
  checked: null,
  action: "release",
});
