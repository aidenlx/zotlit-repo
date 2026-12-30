import { expect } from "@effect/vitest";
import { Context, Effect, Layer, Option, PubSub, Queue, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { App } from "obsidian";
import type { AccountApiFailed } from "@zotlit/account/core/api.ts";
import type { FileLocation } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import type { AnnotationSources, Attachment, AttachmentFile, Item } from "@zotlit/db";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";
import { layerPhoneHttpClient } from "@zotlit/obsidian-kit/http-client-phone.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import {
  layerDeviceStorageFrom,
} from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { fileFor } from "@zotlit/plugin-services/__fixtures__/attachment-file.ts";
import type { MemoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import { memoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import type { FileSyncSource } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { layerFileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { layerAttachmentSpace } from "@zotlit/plugin-services/obsidian/attachment-file/space.ts";
import { layerWebDavAccount } from "@zotlit/plugin-services/obsidian/attachment-file/webdav-account.ts";
import { viewOf } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { makeFileStore } from "@zotlit/plugin-services/worker/attachment-file/file-store.ts";
import type { Md5 } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { AttachmentStore } from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { mobileFileSources } from "#obsidian/mobile/file-sync.ts";
import type { ItemCommand, ItemFiles } from "#obsidian/mobile/item-files.ts";
import { itemLook } from "#obsidian/mobile/item-files.ts";
import type { KeepOnDeviceShape } from "#obsidian/mobile/keep-on-device.ts";
import { KeepOnDevice, layerKeepOnDevice } from "#obsidian/mobile/keep-on-device.ts";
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

const pdfBytes = (bytes: Uint8Array) => ({ bytes, md5: fileFor(bytes).md5 });

export const FILES: Record<string, { bytes: Uint8Array; md5: Md5 }> = {
  [FIRST]: pdfBytes(bytesOf(40, 3)),
  [LATER]: pdfBytes(bytesOf(24, 7)),
  [THIRD]: pdfBytes(bytesOf(56, 11)),
  [NEW_FIRST]: pdfBytes(bytesOf(48, 13)),
};

export const fileOf = (key: string): SourceFile => ({
  md5: FILES[key]!.md5,
  bytes: FILES[key]!.bytes,
  name: `${key}.pdf`,
});

export const located = (key: string): FileLocation => ({
  kind: "located",
  file: {
    url: `https://r2.test/raw/${key}`,
    renewAt: Number.MAX_SAFE_INTEGER,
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
  readonly rangeBytes?: number;
  readonly locate?: (
    key: string,
  ) => Effect.Effect<FileLocation, AccountApiFailed>;
  readonly sources?: readonly FileSyncSource[];
  readonly store?: (
    store: AttachmentStore["Service"],
  ) => AttachmentStore["Service"];
}

export interface KeepLibrary {
  readonly items: Map<string, number>;
  readonly attachments: Map<number, Attachment[]>;
  readonly standalone: Set<string>;
  readonly files: Map<string, AttachmentFile>;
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
    standalone: new Set(),
    files: new Map(Object.entries(FILES).map(([key, {md5}]) => [key, {md5, mtime: 1, size: null}])),
    fileReads: 0,
  };
  const account = {
    plan: "active" as AccountPlanState,
    locates: [] as string[],
  };
  const workspace = new MemoryWorkspace();
  const open: string[] = [];
  const storeLayer = Layer.succeed(AttachmentStore, stand.store?.(store) ?? store);
  const deviceLayer = layerDeviceStorageFrom(device);
  type Reads = ZoteroReads["Service"]["reads"];
  const context = yield* Layer.build(
    layerKeepOnDevice({
      rangeBytes: stand.rangeBytes ?? 8,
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
        ).pipe(
          Layer.provide(layerPhoneHttpClient),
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
        storeLayer,
        deviceLayer,
        layerAttachmentSpace(Effect.sync(() => [...open])).pipe(
          Layer.provide([storeLayer, deviceLayer]),
        ),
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
              AttachmentSources: (({ attachmentKeys }) =>
                Effect.succeed(
                  stubService<AnnotationSources>("AnnotationSources", {
                    attachments: attachmentKeys
                      .filter((key) => library.standalone.has(key))
                      .map((key) => pdf(key, { parentItemID: 0 })),
                  }),
                )) as Reads["AttachmentSources"],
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
            view: Effect.succeed(
              viewOf({
                selected: "web-api",
                status: { kind: "no-key" },
                replace: null,
                removal: false,
              }),
            ),
          }),
        ),
      ]),
    ),
  );
  const keep = Context.get(context, KeepOnDevice);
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
    open,
  };
});

const pause = TestClock.withLive(Effect.sleep("2 millis"));

class StillWaiting extends Schema.TaggedError<
  StillWaiting,
  { readonly brand: unique symbol }
>()("StillWaiting", {
  cause: Schema.Defect(),
}) {}

export const until = (check: () => void) =>
  Effect.try({
    try: check,
    catch: (cause) => StillWaiting.make({ cause }),
  }).pipe(
    Effect.tapError(() => pause),
    Effect.retry({ times: 400 }),
  );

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

export const stateWhen = (
  keep: KeepOnDeviceShape,
  ready: (state: ItemFiles) => boolean,
  itemKey = ITEM,
) =>
  keep.changes.pipe(
    Stream.mapEffect(() => keep.watch(itemKey)),
    Stream.filter((state) => ready(state)),
    Stream.runHead,
    Effect.asVoid,
  );

export const settled = (keep: KeepOnDeviceShape, itemKey = ITEM) =>
  stateWhen(keep, (state) => state.kind !== "downloading", itemKey);

export const isKeptItem = (state: ItemFiles) => state.kind === "kept";

interface Shown {
  readonly notifier: ReturnType<typeof testNotifier>;
  readonly shown: Queue.Queue<void>;
}

export const keepToEnd = Effect.fnUntraced(function* (
  t: Shown & { readonly keep: Option.Option<KeepOnDeviceShape> },
  itemKey: string = ITEM,
  command: ItemCommand = "keep",
) {
  const before = t.notifier.notices.length;
  yield* someKeep(t.keep).send(itemKey, command);
  yield* noticesShown(t, before + 2);
});

export const noticesShown = Effect.fnUntraced(function* (
  t: Shown,
  count: number,
) {
  while (t.notifier.notices.length < count) yield* Queue.take(t.shown);
});

export const noticeShown = Effect.fnUntraced(function* (
  t: Shown,
  title: string,
) {
  while (titles(t.notifier).at(-1) !== title) yield* Queue.take(t.shown);
});

export const titles = (notifier: ReturnType<typeof testNotifier>) =>
  notifier.notices.map(
    ({ messages }) => noticeText(messages.at(-1)!).split("\n")[0],
  );

export const rowsOf = (keep: KeepOnDeviceShape, itemKey = ITEM) =>
  Effect.map(keep.watch(itemKey), (state) => itemLook(state).menu);

export const DOWNLOAD_ROW = {
  title: m.keep_menu_download(),
  icon: "arrow-down-to-line",
  checked: null,
  command: "download",
};
export const REMOVE_ROW = {
  title: m.keep_menu_remove(),
  icon: "trash-2",
  checked: null,
  command: "remove",
};
export const KEEP_ROW = {
  title: m.keep_menu_keep(),
  icon: "circle-check",
  checked: false,
  command: "keep",
};
export const KEPT_ROW = { ...KEEP_ROW, checked: true, command: "unkeep" };
export const stopRow = (percent: number | null) => ({
  title:
    percent === null
      ? m.keep_menu_stop_running()
      : m.keep_menu_stop({ percent }),
  icon: "circle-stop",
  checked: null,
  command: "stop",
});
