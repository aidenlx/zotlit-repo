// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import {
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Queue,
  Redacted,
  Schema,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";
import type { App } from "obsidian";
import { afterEach, vi } from "vitest";

import type { AccountApiFailed } from "@zotlit/account/core/api.ts";
import { layerFileHttpClient } from "@zotlit/account/core/file-source.ts";
import type { FileLocation } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import type {
  AnnotationSources,
  Attachment,
  AttachmentFile,
  Item,
} from "@zotlit/db";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";
import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { MemoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import { memoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import type { DavStandOptions } from "@zotlit/plugin-services/core/attachment-file/__fixtures__/webdav-stand.ts";
import {
  davStand,
  propXml,
} from "@zotlit/plugin-services/core/attachment-file/__fixtures__/webdav-stand.ts";
import { zipOf } from "@zotlit/plugin-services/core/attachment-file/__fixtures__/zip.ts";
import type { FileSyncSource } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { FILE_SYNC_SOURCE_KEY } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import type { KeepStop } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import {
  KEPT_ITEMS_KEY,
  rangesToKeep,
  storedPresence,
  wholeKeptItemsOf,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import type { WebDavRoot } from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import {
  makeWebDav,
  WEBDAV_FILE_LIMIT,
} from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { layerFileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import {
  AttachmentSpace,
  layerAttachmentSpace,
} from "@zotlit/plugin-services/obsidian/attachment-file/space.ts";
import { layerWebDavAccount } from "@zotlit/plugin-services/obsidian/attachment-file/webdav-account.ts";
import type { FileMenuContext } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { makeFileStore } from "@zotlit/plugin-services/worker/attachment-file/file-store.ts";
import type { RangedSource } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  Md5,
  downloadOfBytes,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  AttachmentStore,
  StoreFailed,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";

import { mobileFileSources } from "./file-sync.ts";
import { layerKeepControl } from "./keep-control.ts";
import type { KeepOnDeviceShape } from "./keep-on-device.ts";
import {
  addKeepItems,
  KeepOnDevice,
  keepFileMenu,
  layerKeepOnDevice,
  keepStopOf,
  stopNotice,
} from "./keep-on-device.ts";
import { SOURCE_OWNER } from "./open-attachment.ts";

const ITEM = "PRNT2345";
const FIRST = "ATTA2345";
const LATER = "ATTB2345";
const THIRD = "ATTC2345";
const NEW_FIRST = "ATTN2345";
const ITEM_ID = 7;

const bytesOf = (size: number, seed: number) =>
  Uint8Array.from({ length: size }, (_, i) => (i * seed + 1) & 255);

const FILES: Record<string, { bytes: Uint8Array; md5: Md5 }> = {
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

const OLD_MD5 = Schema.decodeSync(Md5)("c".repeat(32));

const located = (key: string): FileLocation => ({
  kind: "located",
  file: {
    url: `https://r2.test/raw/${key}`,
    expiresAt: Number.MAX_SAFE_INTEGER,
    size: FILES[key]!.bytes.byteLength,
    md5: FILES[key]!.md5,
    name: `${key}.pdf`,
  },
});

const pdf = (key: string, extra: Partial<Attachment> = {}) =>
  stubService<Attachment>("Attachment", {
    key,
    indexedKey: key,
    linkMode: 0,
    contentType: "application/pdf",
    path: `storage:${key}.pdf`,
    ...extra,
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

/** R2 as the stand-in answers it: the asked range of the asked key, 206. */
function serveR2() {
  const r2 = {
    asked: [] as string[],
    inFlight: 0,
    most: 0,
    holdFrom: Number.POSITIVE_INFINITY,
    /** Requests from this index on of an object in `removed` answer 403. */
    removedFrom: Number.POSITIVE_INFINITY,
    removed: new Set<string>(),
    offline: false,
    release: () => {},
  };
  let gate = new Promise<void>((resolve) => {
    r2.release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    async (input: Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      const key = new URL(request.url).pathname.split("/").at(-1)!;
      const range = request.headers.get("range") ?? "";
      const index = r2.asked.push(`${key} ${range}`) - 1;
      r2.inFlight++;
      r2.most = Math.max(r2.most, r2.inFlight);
      try {
        if (index >= r2.holdFrom) await gate;
        if (r2.offline) throw new TypeError("Failed to fetch");
        if (index >= r2.removedFrom && r2.removed.has(key))
          return new Response(null, { status: 403 });
        const bytes = FILES[key]!.bytes;
        const [start = 0, end = 0] = range.slice(6).split("-").map(Number);
        return new Response(bytes.slice(start, end + 1), {
          status: 206,
          headers: {
            "content-range": `bytes ${start}-${end}/${bytes.byteLength}`,
          },
        });
      } finally {
        r2.inFlight--;
      }
    },
  );
  return {
    r2,
    reopen: () => {
      gate = new Promise<void>((resolve) => {
        r2.release = resolve;
      });
    },
  };
}

interface Stand {
  readonly folder?: MemoryStoreFolder;
  readonly device?: Map<string, unknown>;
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

interface KeepLibrary {
  readonly items: Map<string, number>;
  readonly attachments: Map<number, Attachment[]>;
  /** The md5 and mtime that the replica names, by indexed key. */
  readonly files: Map<string, AttachmentFile>;
  /** How many reads of an attachment's file the replica answered. */
  fileReads: number;
}

const keepWith = Effect.fnUntraced(function* (stand: Stand = {}) {
  const notifier = testNotifier();
  const folder = stand.folder ?? memoryStoreFolder();
  const store = yield* makeFileStore(folder);
  const device = stand.device ?? new Map<string, unknown>();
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
        notifier.layer,
        Layer.succeed(AttachmentStore, stand.store?.(store) ?? store),
        layerDeviceStorageFrom({
          loadLocalStorage: (key) => device.get(key) ?? null,
          saveLocalStorage: (key, value) => {
            if (value) device.set(key, value);
            else device.delete(key);
          },
          keys: () => [...device.keys()],
        }),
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
    workspace,
  };
});

/**
 * One step of a wait for work whose end the test cannot name: the fake R2
 * answers on the real event loop. The TestClock stays where it is, so no
 * trigger of a fill fires until the test calls `fireTriggers`.
 */
const pause = TestClock.withLive(Effect.sleep("2 millis"));

/** Polls until `ready` holds, at most 400 steps; answers whether it did. */
const until = Effect.fnUntraced(function* (ready: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (ready()) return true;
    yield* pause;
  }
  return false;
});

/**
 * Fires the triggers of a fill that wait: waits until a trigger holds its
 * quiet time on the TestClock, then moves the clock past it, so the fill
 * runs.
 */
const fireTriggers = TestClock.testClockWith((clock) =>
  Effect.gen(function* () {
    const waiting = yield* until(() => clock.stateUnsafe().sleeps.length > 0);
    expect(waiting, "a trigger of a fill waits").toBe(true);
    yield* clock.adjust("5 millis");
  }),
);

const someKeep = (keep: Option.Option<KeepOnDeviceShape>) =>
  Option.getOrThrowWith(keep, () => new Error("KeepOnDevice is None"));

const stateOf = (keep: KeepOnDeviceShape) => {
  const status = keep.status(ITEM);
  return status.kept ? (status.download?.state ?? "none") : "not kept";
};

const settled = (keep: KeepOnDeviceShape) =>
  until(() => !["running", "none"].includes(stateOf(keep)));

const isWhole = (store: AttachmentStore["Service"], key: string) =>
  Effect.gen(function* () {
    const found = yield* store.find(key);
    if (Option.isNone(found)) return false;
    const presence = yield* store.open(found.value.file, found.value.owner);
    return rangesToKeep(presence, found.value.file.size).length === 0;
  });

const titles = (notifier: ReturnType<typeof testNotifier>) =>
  notifier.notices.map(
    ({ messages }) => noticeText(messages.at(-1)!).split("\n")[0],
  );

it.effect("keeps a PDF that Zotero adds to a kept item later", () =>
  Effect.gen(function* () {
    serveR2();
    const t = yield* keepWith();
    const keep = someKeep(t.keep);

    yield* keep.keep(ITEM);
    yield* settled(keep);
    const first = yield* isWhole(t.store, FIRST);
    t.library.attachments.set(ITEM_ID, [pdf(FIRST), pdf(LATER)]);
    yield* PubSub.publish(t.events, { _tag: "changed" });
    yield* fireTriggers;
    yield* until(() => {
      const status = keep.status(ITEM);
      return status.kept && status.download?.state === "done"
        ? status.download.files === 2
        : false;
    });
    const later = yield* isWhole(t.store, LATER);

    expect({ first, later, status: keep.status(ITEM) }).toEqual({
      first: true,
      later: true,
      status: { kept: true, download: { state: "done", files: 2 } },
    });
  }),
);

it.effect(
  "holds the kept set in a device key, and downloads again what the system cleared from the store",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      const folder = memoryStoreFolder();
      const device = new Map<string, unknown>();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const keep = someKeep((yield* keepWith({ folder, device })).keep);
          yield* keep.keep(ITEM);
          yield* settled(keep);
        }),
      );
      const saved = device.get(KEPT_ITEMS_KEY);
      const before = r2.asked.length;
      folder.clear();

      const restarted = yield* keepWith({ folder, device });
      let whole = false;
      for (let i = 0; i < 200 && !whole; i++) {
        yield* pause;
        whole = yield* isWhole(restarted.store, FIRST);
      }

      expect({
        saved,
        again: r2.asked.length - before,
        whole,
        kept: someKeep(restarted.keep).status(ITEM).kept,
      }).toEqual({ saved: [ITEM], again: 5, whole: true, kept: true });
    }),
);

it.effect("resumes from the ranges the store already holds", () =>
  Effect.gen(function* () {
    const { r2 } = serveR2();
    const t = yield* keepWith();
    const file = { md5: FILES[FIRST]!.md5, size: 40 };
    yield* t.store.open(file, {
      attachmentKey: FIRST,
      itemKey: ITEM,
      name: "A.pdf",
    });
    yield* t.store.write(file, 0, FILES[FIRST]!.bytes.slice(0, 16));
    const keep = someKeep(t.keep);

    yield* keep.keep(ITEM);
    yield* settled(keep);

    expect({ asked: r2.asked, whole: yield* isWhole(t.store, FIRST) }).toEqual({
      asked: [
        `${FIRST} bytes=16-23`,
        `${FIRST} bytes=24-31`,
        `${FIRST} bytes=32-39`,
      ],
      whole: true,
    });
  }),
);

it.effect("has at most two ranges of a file in flight", () =>
  Effect.gen(function* () {
    const { r2 } = serveR2();
    r2.holdFrom = 0;
    const t = yield* keepWith();
    const keep = someKeep(t.keep);

    yield* keep.keep(ITEM);
    yield* until(() => r2.asked.length >= 2);
    yield* pause;
    yield* pause;
    const held = r2.asked.length;
    r2.release();
    yield* settled(keep);

    expect({ held, most: r2.most, state: stateOf(keep) }).toEqual({
      held: 2,
      most: 2,
      state: "done",
    });
  }),
);

it.effect(
  "stops a download at Cancel, leaves the item unkept, and a later keep reads only the rest",
  () =>
    Effect.gen(function* () {
      const { r2, reopen } = serveR2();
      r2.holdFrom = 2;
      const t = yield* keepWith();
      const keep = someKeep(t.keep);

      yield* keep.keep(ITEM);
      yield* until(() => r2.asked.length >= 4);
      const running = stateOf(keep);
      const progress = t.notifier.notices[0]!;
      const cancel = noticeContentOf(progress.messages.at(-1)).actions![0]!;
      cancel.run();
      yield* until(() => stateOf(keep) === "not kept");
      yield* pause;
      yield* pause;
      r2.release();
      reopen();
      r2.holdFrom = Number.POSITIVE_INFINITY;
      const unkept = {
        device: t.device.get(KEPT_ITEMS_KEY),
        hidden: progress.hidden,
      };
      const asked = r2.asked.length;

      yield* keep.keep(ITEM);
      yield* settled(keep);

      expect({
        running,
        cancel: cancel.label,
        unkept,
        notices: titles(t.notifier),
        resumed: r2.asked.slice(asked),
      }).toEqual({
        running: "running",
        cancel: m.modal_cancel(),
        unkept: { device: undefined, hidden: true },
        notices: [
          m.keep_notice_downloading(),
          m.keep_notice_cancelled(),
          m.keep_notice_downloading(),
          m.keep_notice_done({ count: 1 }),
        ],
        resumed: [
          `${FIRST} bytes=16-23`,
          `${FIRST} bytes=24-31`,
          `${FIRST} bytes=32-39`,
        ],
      });
    }),
);

it.effect.each<[KeepStop, Stand, AccountPlanState, () => string]>([
  ["signed-out", {}, "signed-out", m.keep_stop_signed_out],
  [
    "plan-required",
    {
      locate: () =>
        Effect.succeed({
          kind: "unavailable",
          reason: { kind: "plan-required" },
        }),
    },
    "active",
    m.keep_stop_plan_required,
  ],
  [
    "offline",
    {
      locate: () =>
        Effect.succeed({ kind: "unavailable", reason: { kind: "offline" } }),
    },
    "active",
    m.keep_stop_offline,
  ],
  [
    "not-in-source",
    {
      locate: () =>
        Effect.succeed({
          kind: "unavailable",
          reason: { kind: "not-in-source" },
        }),
    },
    "active",
    m.keep_stop_not_in_cloud,
  ],
  [
    "several-files",
    {
      locate: () =>
        Effect.succeed({
          kind: "unavailable",
          reason: { kind: "several-files" },
        }),
    },
    "active",
    m.keep_stop_several_files,
  ],
])("stops as %s with its notice", ([reason, stand, plan, title]) =>
  Effect.gen(function* () {
    const { r2 } = serveR2();
    const t = yield* keepWith(stand);
    t.account.plan = plan;
    const keep = someKeep(t.keep);

    yield* keep.keep(ITEM);
    yield* settled(keep);

    expect({
      status: keep.status(ITEM),
      notice: titles(t.notifier).at(-1),
      locates: t.account.locates.length,
      reads: r2.asked.length,
    }).toEqual({
      status: { kept: true, download: { state: "failed", reason } },
      notice: title(),
      locates: reason === "signed-out" ? 0 : 1,
      reads: 0,
    });
  }),
);

it.effect(
  "stops as offline when the device loses the network during a read, and goes on when it is back online",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      r2.offline = true;
      const t = yield* keepWith();
      const keep = someKeep(t.keep);

      yield* keep.keep(ITEM);
      yield* settled(keep);
      for (let i = 0; i < 10; i++) yield* pause;
      r2.offline = false;
      for (let i = 0; i < 10; i++) yield* pause;
      const stopped = keep.status(ITEM);
      window.dispatchEvent(new Event("online"));
      yield* fireTriggers;
      yield* until(
        () => stateOf(keep) === "running" || stateOf(keep) === "done",
      );
      yield* settled(keep);

      expect({
        stopped,
        after: keep.status(ITEM),
        whole: yield* isWhole(t.store, FIRST),
      }).toEqual({
        stopped: {
          kept: true,
          download: { state: "failed", reason: "offline" },
        },
        after: { kept: true, download: { state: "done", files: 1 } },
        whole: true,
      });
    }),
);

it.effect(
  "replaces part of an older file when ZotLit Cloud holds a new one",
  () =>
    Effect.gen(function* () {
      serveR2();
      const t = yield* keepWith();
      const old = { md5: OLD_MD5, size: 40 };
      yield* t.store.open(old, {
        attachmentKey: FIRST,
        itemKey: ITEM,
        name: "A.pdf",
      });
      yield* t.store.write(old, 0, new Uint8Array(16));
      const keep = someKeep(t.keep);

      yield* keep.keep(ITEM);
      yield* settled(keep);
      const found = yield* t.store.find(FIRST);
      const oldBytes = yield* t.store.read(old, 0, 16);

      expect({
        md5: Option.map(found, ({ file }) => file.md5),
        whole: yield* isWhole(t.store, FIRST),
        old: Option.isSome(oldBytes),
      }).toEqual({
        md5: Option.some(FILES[FIRST]!.md5),
        whole: true,
        old: false,
      });
    }),
);

it.effect(
  "drops the old bytes when the file changes in ZotLit Cloud during a download, and downloads the new file at the next fill",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      r2.removed.add(FIRST);
      r2.removedFrom = 2;
      const t = yield* keepWith({
        locate: (key) =>
          Effect.sync(() =>
            r2.asked.length === 0 ? located(key) : located(NEW_FIRST),
          ),
      });
      const keep = someKeep(t.keep);
      const old = { md5: FILES[FIRST]!.md5, size: 40 };
      const oldHeld = Effect.map(t.store.read(old, 0, 8), (bytes) =>
        Option.isSome(bytes),
      );

      yield* keep.keep(ITEM);
      yield* settled(keep);
      const stopped = {
        status: keep.status(ITEM),
        notice: titles(t.notifier).at(-1),
        found: yield* Effect.map(t.store.find(FIRST), (found) =>
          Option.isSome(found),
        ),
        old: yield* oldHeld,
        objects: [...new Set(r2.asked.map((asked) => asked.split(" ")[0]))],
      };
      const asked = r2.asked.length;
      yield* PubSub.publish(t.events, { _tag: "changed" });
      yield* fireTriggers;
      yield* until(() => stateOf(keep) === "done");
      const found = yield* t.store.find(FIRST);
      const bytes = Option.isSome(found)
        ? yield* t.store.read(found.value.file, 0, found.value.file.size)
        : Option.none();

      expect({
        stopped,
        after: keep.status(ITEM),
        md5: Option.map(found, ({ file }) => file.md5),
        bytes: Option.getOrNull(bytes),
        objects: [
          ...new Set(r2.asked.slice(asked).map((a) => a.split(" ")[0])),
        ],
        old: yield* oldHeld,
      }).toEqual({
        stopped: {
          status: {
            kept: true,
            download: { state: "failed", reason: "failed" },
          },
          notice: m.keep_stop_failed(),
          found: false,
          old: false,
          objects: [FIRST],
        },
        after: { kept: true, download: { state: "done", files: 1 } },
        md5: Option.some(FILES[NEW_FIRST]!.md5),
        bytes: FILES[NEW_FIRST]!.bytes,
        objects: [NEW_FIRST],
        old: false,
      });
    }),
);

it.effect(
  "takes a file that the store holds whole as done, with no request, also signed out",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      const t = yield* keepWith();
      t.account.plan = "signed-out";
      const file = { md5: FILES[FIRST]!.md5, size: 40 };
      yield* t.store.open(file, {
        attachmentKey: FIRST,
        itemKey: ITEM,
        name: "A.pdf",
      });
      yield* t.store.write(file, 0, FILES[FIRST]!.bytes);
      const keep = someKeep(t.keep);

      yield* keep.keep(ITEM);
      yield* settled(keep);

      expect({
        status: keep.status(ITEM),
        locates: t.account.locates.length,
        reads: r2.asked.length,
      }).toEqual({
        status: { kept: true, download: { state: "done", files: 1 } },
        locates: 0,
        reads: 0,
      });
    }),
);

it.effect(
  "keeps PDF files that Zotero stores, and leaves out links and other files",
  () =>
    Effect.gen(function* () {
      serveR2();
      const t = yield* keepWith();
      t.library.attachments.set(ITEM_ID, [
        pdf(FIRST),
        pdf("LNKD2345", { linkMode: 2 }),
        pdf("HTML2345", { contentType: "text/html", path: "storage:a.html" }),
      ]);
      const keep = someKeep(t.keep);

      yield* keep.keep(ITEM);
      yield* settled(keep);

      expect({ status: keep.status(ITEM), locates: t.account.locates }).toEqual(
        {
          status: { kept: true, download: { state: "done", files: 1 } },
          locates: [FIRST],
        },
      );
    }),
);

it.effect(
  "counts the bytes of all PDFs of the item, so its percentage never goes down",
  () =>
    Effect.gen(function* () {
      serveR2();
      const t = yield* keepWith();
      t.library.attachments.set(ITEM_ID, [pdf(FIRST), pdf(LATER), pdf(THIRD)]);
      const keep = someKeep(t.keep);

      yield* keep.keep(ITEM);
      yield* settled(keep);
      const steps = t.notifier.notices[0]!.messages.map((message) => {
        const progress = noticeContentOf(message).progress;
        return typeof progress === "object"
          ? Math.floor((progress.value / progress.max) * 100)
          : 0;
      });

      expect({
        falls: steps.filter((percent, i) => i > 0 && percent < steps[i - 1]!),
        hundreds: steps.filter((percent) => percent === 100).length,
        status: keep.status(ITEM),
      }).toEqual({
        falls: [],
        hundreds: 2,
        status: { kept: true, download: { state: "done", files: 3 } },
      });
    }),
);

it("tells the limit of the case in the notice of a file too large to keep, and a size that the server did not give", () => {
  const actions = { signIn: () => {}, open: () => {} };
  const title = (size: number | null, limit: number) =>
    stopNotice(
      keepStopOf("webdav", { kind: "over-size-limit", size, limit }),
      actions,
    ).title;
  expect({
    whole: title(WHOLE_FILE_LIMIT + 1, WHOLE_FILE_LIMIT),
    ranged: title(WEBDAV_FILE_LIMIT + 1, WEBDAV_FILE_LIMIT),
    unknown: title(null, WHOLE_FILE_LIMIT),
  }).toEqual({
    whole: m.keep_stop_over_size({ limit: 20 }),
    ranged: m.keep_stop_over_file_limit({ limit: 1 }),
    unknown: m.keep_stop_size_unknown(),
  });
});

it("adds the redirect case to the stop of a WebDAV server that refused the user name and password", () => {
  const notice = stopNotice("webdav-refused", {
    signIn: () => {},
    open: () => {},
  });
  expect(notice.lines).toEqual([m.notice_open_mobile_webdav_refused_address()]);
});

it("titles the notice of each stop with its own message", () => {
  const actions = { signIn: () => {}, open: () => {} };
  const reasons: KeepStop[] = [
    "signed-out",
    "plan-required",
    "offline",
    "not-in-source",
    "several-files",
    "store-failed",
    "device-full",
    "failed",
  ];
  expect(
    reasons.map((reason) => {
      const notice = stopNotice(reason, actions);
      return [
        reason,
        notice.title,
        (notice.actions ?? []).map(({ label }) => label),
      ];
    }),
  ).toEqual([
    [
      "signed-out",
      m.keep_stop_signed_out(),
      [m.settings_account_sign_in_action()],
    ],
    [
      "plan-required",
      m.keep_stop_plan_required(),
      [m.notice_open_mobile_plans_action()],
    ],
    ["offline", m.keep_stop_offline(), []],
    ["not-in-source", m.keep_stop_not_in_cloud(), []],
    ["several-files", m.keep_stop_several_files(), []],
    ["store-failed", m.keep_stop_store_failed(), []],
    ["device-full", m.keep_stop_device_full(), []],
    ["failed", m.keep_stop_failed(), []],
  ]);
});

const rowsOf = (keep: KeepOnDeviceShape, itemKey = ITEM) => {
  const menu = new Menu();
  const ran: unknown[] = [];
  addKeepItems(menu as never, itemKey, {
    keep,
    run: (effect) => ran.push(effect),
    section: "open",
  });
  return menu.items.map((item) => ({
    title: item.title,
    checked: item.checked ?? false,
  }));
};

it.effect("gives the menu rows of each state of a kept item", () =>
  Effect.gen(function* () {
    const { r2, reopen } = serveR2();
    const t = yield* keepWith();
    const keep = someKeep(t.keep);
    const unkept = rowsOf(keep);
    r2.holdFrom = 2;
    yield* keep.keep(ITEM);
    yield* until(() => r2.asked.length >= 4);
    const running = rowsOf(keep);
    r2.offline = true;
    r2.release();
    yield* settled(keep);
    const failed = rowsOf(keep);
    r2.offline = false;
    reopen();
    r2.holdFrom = Number.POSITIVE_INFINITY;
    yield* keep.keep(ITEM);
    yield* settled(keep);
    const done = rowsOf(keep);

    expect({
      unkept,
      running,
      failed,
      done,
      group: rowsOf(keep, "PRNT2345g118"),
    }).toEqual({
      unkept: [{ title: m.keep_menu_keep(), checked: false }],
      running: [{ title: m.keep_menu_stop({ percent: 40 }), checked: false }],
      failed: [
        { title: m.keep_menu_keep(), checked: true },
        { title: m.keep_menu_retry(), checked: false },
      ],
      done: [{ title: m.keep_menu_keep(), checked: true }],
      group: [{ title: m.keep_menu_keep(), checked: false }],
    });
  }),
);

it.effect("answers the item menu of the Library View with the same rows", () =>
  Effect.gen(function* () {
    serveR2();
    const t = yield* keepWith();
    const menu = new Menu();
    t.workspace.trigger("zotlit:item-menu", menu, {
      source: "library-view",
      indexedKey: ITEM,
    });
    expect(menu.items.map((item) => item.title)).toEqual([m.keep_menu_keep()]);
  }),
);

it.effect(
  "offers Keep from Zotero storage in a build with no ZotLit Cloud",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      const t = yield* keepWith({ cloud: false });
      const itemMenu = new Menu();
      t.workspace.trigger("zotlit:item-menu", itemMenu, {
        source: "library-view",
        indexedKey: ITEM,
      });
      const fileMenu = new Menu();
      keepFileMenu(t.keep, () => {})(
        fileMenu as never,
        stubService<FileMenuContext>("FileMenuContext", { itemKey: ITEM }),
      );
      yield* pause;
      yield* pause;

      expect({
        keep: Option.isSome(t.keep),
        itemMenu: itemMenu.items.map((item) => item.title),
        fileMenu: fileMenu.items.map((item) => item.title),
        reads: r2.asked.length,
      }).toEqual({
        keep: true,
        itemMenu: [m.keep_menu_keep()],
        fileMenu: [m.keep_menu_keep()],
        reads: 0,
      });
    }),
);

it.effect(
  "keeps the part of a file that a Keep download is filling out of a clear of files that are not kept",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      r2.holdFrom = 1;
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      yield* keep.keep(ITEM);
      yield* until(() => r2.asked.length >= 3);
      const space = yield* Effect.map(AttachmentSpace, (found) =>
        Option.getOrThrow(found),
      ).pipe(
        Effect.provide(layerAttachmentSpace(Effect.succeed([]))),
        Effect.provideService(AttachmentStore, t.store),
        Effect.provide(
          layerDeviceStorageFrom({
            loadLocalStorage: (key) => t.device.get(key) ?? null,
            saveLocalStorage: () => {},
            keys: () => [...t.device.keys()],
          }),
        ),
      );
      const cleared = yield* space.clear;
      r2.release();
      yield* settled(keep);
      expect({
        freed: cleared.freed,
        kept: cleared.usage.kept > 0,
        state: stateOf(keep),
        whole: yield* isWhole(t.store, FIRST),
      }).toEqual({ freed: 0, kept: true, state: "done", whole: true });
    }),
);

it.effect(
  "repairs the owner record that an older build wrote with the attachment key, so a clear leaves the kept file",
  () =>
    Effect.gen(function* () {
      serveR2();
      const folder = memoryStoreFolder();
      const { bytes, md5 } = FILES[FIRST]!;
      const file = { md5, size: bytes.byteLength };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const older = yield* makeFileStore(folder);
          yield* older.open(file, {
            attachmentKey: FIRST,
            itemKey: FIRST,
            name: `${FIRST}.pdf`,
          });
          yield* older.write(file, 0, bytes);
        }),
      );
      const t = yield* keepWith({ folder });
      const keep = someKeep(t.keep);
      yield* keep.keep(ITEM);
      yield* settled(keep);
      const cleared = yield* t.store.evict(
        { kind: "clear" },
        { keptItems: [ITEM], open: [] },
      );
      expect({
        state: stateOf(keep),
        freed: cleared.freed,
        whole: yield* isWhole(t.store, FIRST),
      }).toEqual({ state: "done", freed: 0, whole: true });
    }),
);

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type ControlExtension = Parameters<ReaderApi["addExtension"]>[0];
type SourceContext = Parameters<
  NonNullable<ControlExtension["attachSource"]>
>[0];

interface SourceTab {
  readonly key: string;
  readonly owner: string | null;
  readonly slot: HTMLElement;
  readonly attached: Map<ControlExtension, Disposable | void>;
}

interface ControlStand {
  /** The read of the replica that names the item of an attachment fails. */
  readonly replicaFails?: boolean;
  /** What the Reader connection goes through: connected once by default. */
  readonly connection?: Stream.Stream<"connected" | "absent">;
}

/**
 * The Keep control over `t.keep`, beside a stand-in of the ZotLit Reader
 * that attaches each extension to its source tabs as the Reader does: at
 * once to a tab that opens, late to the tabs open when it is added, and off
 * at close and at remove.
 */
const controlWith = Effect.fnUntraced(function* (
  t: {
    readonly keep: Option.Option<KeepOnDeviceShape>;
    readonly events: PubSub.PubSub<ZoteroReadsEvent>;
  },
  stand: ControlStand = {},
  scope?: Scope.Scope,
) {
  const extensions: ControlExtension[] = [];
  const tabs = new Set<SourceTab>();
  const added = { count: 0, removed: 0 };
  const attach = (tab: SourceTab, extension: ControlExtension) => {
    const context: SourceContext = {
      reader: stubService<SourceContext["reader"]>("PdfReader", {
        slot: () => tab.slot,
      }),
      host: {
        kind: "view",
        source: { key: tab.key, name: `${tab.key}.pdf`, owner: tab.owner },
        view: null,
        restored: false,
        unloading: () => false,
      },
      subpath: null,
    };
    tab.attached.set(extension, extension.attachSource?.(context));
  };
  const detach = (tab: SourceTab, extension: ControlExtension) => {
    tab.attached.get(extension)?.[Symbol.dispose]();
    tab.attached.delete(extension);
  };
  const api = stubService<ReaderApi>("ReaderApi", {
    addExtension: (extension) => {
      added.count++;
      extensions.push(extension);
      for (const tab of tabs) attach(tab, extension);
      return () => {
        added.removed++;
        extensions.splice(extensions.indexOf(extension), 1);
        for (const tab of tabs) detach(tab, extension);
      };
    },
  });
  const connected: ReaderConnectionState = { status: "connected", api };
  const layer = layerKeepControl.pipe(
    Layer.provide([
      Layer.succeed(KeepOnDevice, KeepOnDevice.of(t.keep)),
      Layer.succeed(
        LibrarySource,
        stubService<LibrarySource["Service"]>("LibrarySource", {
          reads: stubService<LibrarySource["Service"]["reads"]>("ZoteroReads", {
            AttachmentSources: (({ attachmentKeys }) =>
              stand.replicaFails
                ? Effect.fail(
                    DbUnavailable.make({
                      message: "The replica could not be read",
                    }),
                  )
                : Effect.succeed(
                    stubService<AnnotationSources>("AnnotationSources", {
                      attachments: attachmentKeys.map((indexedKey) =>
                        stubService<Attachment>("Attachment", {
                          indexedKey,
                          parentItemID: ITEM_ID,
                        }),
                      ),
                      parentItems: [
                        stubService<Item>("Item", {
                          itemID: ITEM_ID,
                          key: ITEM,
                        }),
                      ],
                    }),
                  )) as LibrarySource["Service"]["reads"]["AttachmentSources"],
          }),
        }),
      ),
      Layer.succeed(
        ZoteroReads,
        stubService<ZoteroReads["Service"]>("ZoteroReads", {
          events: Stream.fromPubSub(t.events),
          changes: Stream.never,
        }),
      ),
      Layer.succeed(
        ReaderConnection,
        ReaderConnection.of({
          current: Effect.succeed(connected),
          changes: (stand.connection ?? Stream.make("connected")).pipe(
            Stream.map((status) =>
              status === "connected" ? connected : { status },
            ),
          ),
        }),
      ),
    ]),
  );
  if (scope) yield* Layer.buildWithScope(layer, scope);
  else yield* Layer.build(layer);
  const open = (key: string, owner: string | null = SOURCE_OWNER) => {
    const tab: SourceTab = {
      key,
      owner,
      slot: createDiv(),
      attached: new Map(),
    };
    tabs.add(tab);
    for (const extension of extensions) attach(tab, extension);
    return {
      slot: tab.slot,
      close: () => {
        for (const extension of extensions) detach(tab, extension);
        tabs.delete(tab);
      },
    };
  };
  return { open, extensions, added };
});

/** What the control in `slot` shows, or null when it shows none. */
const controlOf = (slot: HTMLElement) => {
  const root = slot.firstElementChild;
  if (root === null || !root.instanceOf(HTMLElement) || root.hidden === true)
    return null;
  const button = root.querySelector<HTMLElement>("[role=button]")!;
  return {
    label: button.getAttribute("aria-label"),
    pressed: button.getAttribute("aria-pressed") === "true",
    disabled: button.getAttribute("aria-disabled") === "true",
    text: root.lastElementChild?.textContent ?? "",
  };
};

const tap = (slot: HTMLElement) =>
  slot.querySelector<HTMLElement>("[role=button]")!.click();

/** Selects the row titled `title` in the file menu of the literature note. */
const selectInMenu = Effect.fnUntraced(function* (
  keep: Option.Option<KeepOnDeviceShape>,
  title: string,
) {
  const menu = new Menu();
  const ran: Effect.Effect<void>[] = [];
  keepFileMenu(keep, (effect) => ran.push(effect))(
    menu as never,
    stubService<FileMenuContext>("FileMenuContext", { itemKey: ITEM }),
  );
  menu.items.find((item) => item.title === title)?.click();
  for (const effect of ran) yield* effect;
});

const NOT_KEPT = {
  label: m.keep_menu_keep(),
  pressed: false,
  disabled: false,
  text: "",
};
const KEPT = {
  label: m.keep_control_kept(),
  pressed: true,
  disabled: false,
  text: "",
};

it.effect(
  "shows in the Reader what the menu of the literature note shows, and each follows a keep or a stop in the other with no reload",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      const c = yield* controlWith(t);
      const tab = c.open(FIRST);
      const seen = (want: unknown) =>
        until(
          () => JSON.stringify(controlOf(tab.slot)) === JSON.stringify(want),
        );
      const RUNNING = {
        label: m.keep_menu_stop({ percent: 40 }),
        pressed: true,
        disabled: false,
        text: "40%",
      };

      const unkept = yield* seen(NOT_KEPT);
      const unkeptMenu = rowsOf(keep);
      r2.holdFrom = 2;
      tap(tab.slot);
      yield* until(() => r2.asked.length >= 4);
      const running = yield* seen(RUNNING);
      const runningMenu = rowsOf(keep);
      tap(tab.slot);
      const stopped = yield* seen(NOT_KEPT);
      const stoppedMenu = rowsOf(keep);
      r2.holdFrom = Number.POSITIVE_INFINITY;
      r2.release();
      yield* selectInMenu(t.keep, m.keep_menu_keep());
      yield* settled(keep);
      const keptFromMenu = yield* seen(KEPT);
      yield* selectInMenu(t.keep, m.keep_menu_keep());
      const unkeptFromMenu = yield* seen(NOT_KEPT);

      expect({
        unkept,
        unkeptMenu,
        running,
        runningMenu,
        stopped,
        stoppedMenu,
        keptFromMenu,
        unkeptFromMenu,
        kept: keep.status(ITEM).kept,
        device: t.device.get(KEPT_ITEMS_KEY) ?? null,
      }).toEqual({
        unkept: true,
        unkeptMenu: [{ title: m.keep_menu_keep(), checked: false }],
        running: true,
        runningMenu: [
          { title: m.keep_menu_stop({ percent: 40 }), checked: false },
        ],
        stopped: true,
        stoppedMenu: [{ title: m.keep_menu_keep(), checked: false }],
        keptFromMenu: true,
        unkeptFromMenu: true,
        kept: false,
        device: null,
      });
    }),
);

it.effect(
  "shows a download that stopped with its reason, as the menu does, also for a signed-out account and a plan that ended",
  () =>
    Effect.gen(function* () {
      serveR2();
      const signedOut = yield* keepWith();
      signedOut.account.plan = "signed-out";
      const ended = yield* keepWith({
        locate: () =>
          Effect.succeed({
            kind: "unavailable",
            reason: { kind: "plan-required" },
          }),
      });
      const looks = [];
      for (const [t, reason] of [
        [signedOut, m.keep_stop_signed_out()],
        [ended, m.keep_stop_plan_required()],
      ] as const) {
        const tab = (yield* controlWith(t)).open(FIRST);
        yield* until(() => controlOf(tab.slot)?.label === m.keep_menu_keep());
        tap(tab.slot);
        yield* until(
          () =>
            controlOf(tab.slot)?.label === m.keep_control_stopped({ reason }),
        );
        looks.push({
          control: controlOf(tab.slot),
          menu: rowsOf(someKeep(t.keep)),
        });
      }

      const stoppedMenu = [
        { title: m.keep_menu_keep(), checked: true },
        { title: m.keep_menu_retry(), checked: false },
      ];
      expect(looks).toEqual([
        {
          control: {
            label: m.keep_control_stopped({ reason: m.keep_stop_signed_out() }),
            pressed: true,
            disabled: false,
            text: "",
          },
          menu: stoppedMenu,
        },
        {
          control: {
            label: m.keep_control_stopped({
              reason: m.keep_stop_plan_required(),
            }),
            pressed: true,
            disabled: false,
            text: "",
          },
          menu: stoppedMenu,
        },
      ]);
    }),
);

it.effect(
  "follows the item: two PDFs of one item show the same state, and a keep from one shows in both",
  () =>
    Effect.gen(function* () {
      serveR2();
      const t = yield* keepWith();
      const c = yield* controlWith(t);
      const first = c.open(FIRST);
      const later = c.open(LATER);
      yield* until(() => controlOf(later.slot)?.label === m.keep_menu_keep());
      tap(first.slot);
      yield* settled(someKeep(t.keep));
      const both = yield* until(
        () =>
          controlOf(first.slot)?.label === KEPT.label &&
          controlOf(later.slot)?.label === KEPT.label,
      );

      expect({
        both,
        first: controlOf(first.slot),
        later: controlOf(later.slot),
        device: t.device.get(KEPT_ITEMS_KEY),
      }).toEqual({ both: true, first: KEPT, later: KEPT, device: [ITEM] });
    }),
);

it.effect(
  "attaches only to a source view of ZotLit, a group item's too: none on another plugin's source or a source with no owner, none on a vault PDF",
  () =>
    Effect.gen(function* () {
      serveR2();
      const t = yield* keepWith();
      const c = yield* controlWith(t);
      const ours = c.open(FIRST);
      const other = c.open(FIRST, "other-plugin");
      const unowned = c.open(FIRST, null);
      const group = c.open(`${FIRST}g118`);
      yield* until(() => controlOf(ours.slot) !== null);
      yield* pause;

      expect({
        ours: controlOf(ours.slot),
        other: other.slot.childElementCount,
        unowned: unowned.slot.childElementCount,
        group: controlOf(group.slot),
        groupMenu: rowsOf(someKeep(t.keep), "PRNT2345g118"),
        vault: c.extensions.map((extension) => [
          extension.id,
          "attach" in extension,
        ]),
      }).toEqual({
        ours: NOT_KEPT,
        other: 0,
        unowned: 0,
        group: NOT_KEPT,
        groupMenu: [{ title: m.keep_menu_keep(), checked: false }],
        vault: [["zotlit-keep-on-device", false]],
      });
    }),
);

it.effect(
  "is disabled with its reason while the replica cannot name the item, writes no key at a tap, and comes on when the library changes",
  () =>
    Effect.gen(function* () {
      serveR2();
      const t = yield* keepWith();
      const replica = { replicaFails: true };
      const tab = (yield* controlWith(t, replica)).open(FIRST);
      yield* until(() => controlOf(tab.slot) !== null);
      tap(tab.slot);
      yield* pause;
      yield* pause;
      const unnamed = controlOf(tab.slot);
      const device = t.device.get(KEPT_ITEMS_KEY) ?? null;
      replica.replicaFails = false;
      yield* PubSub.publish(t.events, { _tag: "changed" });
      const named = yield* until(
        () => controlOf(tab.slot)?.label === m.keep_menu_keep(),
      );

      expect({ unnamed, device, named }).toEqual({
        unnamed: {
          label: m.keep_control_unnamed(),
          pressed: false,
          disabled: true,
          text: "",
        },
        device: null,
        named: true,
      });
    }),
);

it.effect("adds its control in a build with no ZotLit Cloud", () =>
  Effect.gen(function* () {
    serveR2();
    const t = yield* keepWith({ cloud: false });
    const c = yield* controlWith(t);
    const tab = c.open(FIRST);
    yield* until(() => controlOf(tab.slot) !== null);

    expect({ added: c.added.count, control: controlOf(tab.slot) }).toEqual({
      added: 1,
      control: NOT_KEPT,
    });
  }),
);

it.effect(
  "gives a tab that was open before ZotLit connected its control when ZotLit connects, and takes it off when the Reader goes",
  () =>
    Effect.gen(function* () {
      serveR2();
      const t = yield* keepWith();
      const connection = yield* Queue.unbounded<"connected" | "absent">();
      const c = yield* controlWith(t, {
        connection: Stream.fromQueue(connection),
      });
      const restored = c.open(FIRST);
      yield* pause;
      const before = restored.slot.childElementCount;
      yield* Queue.offer(connection, "connected");
      const shown = yield* until(() => controlOf(restored.slot) !== null);
      yield* Queue.offer(connection, "absent");
      const gone = yield* until(() => restored.slot.childElementCount === 0);

      expect({ before, shown, gone, added: c.added }).toEqual({
        before: 0,
        shown: true,
        gone: true,
        added: { count: 1, removed: 1 },
      });
    }),
);

it.effect(
  "comes off when its tab closes and when ZotLit unloads, and follows no change after that",
  () =>
    Effect.gen(function* () {
      serveR2();
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      const scope = yield* Scope.make();
      const c = yield* controlWith(t, {}, scope);
      const closed = c.open(FIRST);
      const open = c.open(LATER);
      yield* until(() => controlOf(open.slot) !== null);
      const closedRoot = closed.slot.firstElementChild!;
      closed.close();
      const afterClose = closed.slot.childElementCount;
      const openRoot = open.slot.firstElementChild!;
      yield* Scope.close(scope, Exit.void);
      const afterUnload = open.slot.childElementCount;
      yield* keep.keep(ITEM);
      yield* settled(keep);
      yield* pause;

      expect({
        afterClose,
        afterUnload,
        removed: c.added.removed,
        labels: [closedRoot, openRoot].map((root) =>
          root.querySelector("[role=button]")?.getAttribute("aria-label"),
        ),
      }).toEqual({
        afterClose: 0,
        afterUnload: 0,
        removed: 1,
        labels: [m.keep_menu_keep(), m.keep_menu_keep()],
      });
    }),
);

/** A source that holds the files of `FILES`, and records each locate. */
function otherSource(asked: string[]): FileSyncSource {
  const ranged = (key: string): RangedSource => ({
    kind: "ranged",
    md5: FILES[key]!.md5,
    size: FILES[key]!.bytes.byteLength,
    read: (offset, length) =>
      Effect.succeed(FILES[key]!.bytes.slice(offset, offset + length)),
  });
  return {
    id: "webdav",
    shape: "ranged",
    need: Effect.succeed(null),
    locate: ({ key }) =>
      Effect.sync(() => {
        asked.push(key);
        return { kind: "file", name: `${key}.pdf`, source: ranged(key) };
      }),
    network: (key) => Effect.succeed(ranged(key)),
  };
}

it.effect(
  "leaves stored files when the file sync source changes, and the next fill asks the new source for what the store lacks",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      const asked: string[] = [];
      const device = new Map<string, unknown>();
      const t = yield* keepWith({ device, sources: [otherSource(asked)] });
      const keep = someKeep(t.keep);
      yield* keep.keep(ITEM);
      yield* settled(keep);
      const fromCloud = [...t.account.locates];
      const fetched = r2.asked.length;

      device.set(FILE_SYNC_SOURCE_KEY, "webdav");
      const firstAfterChange = yield* isWhole(t.store, FIRST);
      t.library.attachments.set(ITEM_ID, [pdf(FIRST), pdf(LATER)]);
      yield* PubSub.publish(t.events, { _tag: "changed" });
      yield* fireTriggers;
      yield* until(() => {
        const status = keep.status(ITEM);
        return status.kept && status.download?.state === "done"
          ? status.download.files === 2
          : false;
      });
      const first = yield* isWhole(t.store, FIRST);
      const later = yield* isWhole(t.store, LATER);

      expect({
        fromCloud,
        firstAfterChange,
        first,
        later,
        cloudAfterChange: t.account.locates.slice(fromCloud.length),
        r2AfterChange: r2.asked.slice(fetched),
        asked,
      }).toEqual({
        fromCloud: [FIRST],
        firstAfterChange: true,
        first: true,
        later: true,
        cloudAfterChange: [],
        r2AfterChange: [],
        asked: [LATER],
      });
    }),
);

/**
 * Zotero storage as a whole source of each file in `FILES`: `answer` can
 * give a reason in place of the file, or a download that is not the file
 * the library names. Each download is counted, and `log` records each
 * locate and download in order.
 */
function wholeSource(
  downloads: string[],
  answer: (key: string) => "file" | "over-size-limit" | "changed" = () =>
    "file",
  log: string[] = [],
): FileSyncSource {
  return {
    id: "zotero-storage",
    shape: "whole",
    need: Effect.succeed(null),
    locate: ({ key }) =>
      Effect.sync(() => {
        log.push(`locate ${key}`);
        return key;
      }).pipe(
        Effect.map((key) =>
          answer(key) === "over-size-limit"
            ? {
                kind: "unavailable",
                reason: {
                  kind: "over-size-limit",
                  size: WHOLE_FILE_LIMIT + 1,
                  limit: WHOLE_FILE_LIMIT,
                },
              }
            : {
                kind: "file",
                name: `${key}.pdf`,
                source: {
                  kind: "whole",
                  md5: FILES[key]!.md5,
                  size: FILES[key]!.bytes.byteLength,
                  download: downloadOfBytes(
                    Effect.suspend(() => {
                      downloads.push(key);
                      log.push(`download ${key}`);
                      return answer(key) === "changed"
                        ? Effect.fail(
                            SourceReadFailed.make({
                              reason: "changed",
                              message: "not the file the library names",
                            }),
                          )
                        : Effect.succeed(FILES[key]!.bytes);
                    }),
                  ),
                },
              },
        ),
      ),
  };
}

const GROUP_ITEM = `${ITEM}g118`;

const groupSettled = (keep: KeepOnDeviceShape) =>
  until(() => {
    const status = keep.status(GROUP_ITEM);
    return status.kept && status.download?.state !== "running";
  });

/** A group item that holds FIRST, as the replica names it. */
const withGroupItem = (t: { readonly library: KeepLibrary }) => {
  t.library.items.set(GROUP_ITEM, 8);
  t.library.attachments.set(8, [
    pdf(FIRST, { groupID: 118, indexedKey: `${FIRST}g118` }),
  ]);
};

it.effect(
  "keeps a group item from Zotero storage with one whole download, and eviction counts its file as kept",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2();
      const downloads: string[] = [];
      const t = yield* keepWith({ sources: [wholeSource(downloads)] });
      withGroupItem(t);
      const keep = someKeep(t.keep);
      yield* keep.keep(GROUP_ITEM);
      yield* groupSettled(keep);
      const found = yield* t.store.find(FIRST);
      const usage = yield* t.store.usage([
        ...Option.getOrThrow(wholeKeptItemsOf(t.device.get(KEPT_ITEMS_KEY))),
      ]);
      expect({
        status: keep.status(GROUP_ITEM),
        kept: t.device.get(KEPT_ITEMS_KEY),
        downloads,
        r2: r2.asked,
        owner: Option.map(found, ({ owner }) => owner),
        usage,
        outcome: noticeText(t.notifier.notices.at(-1)!.messages.at(-1)!),
      }).toEqual({
        status: { kept: true, download: { state: "done", files: 1 } },
        kept: [GROUP_ITEM],
        downloads: [FIRST],
        r2: [],
        owner: Option.some({
          attachmentKey: FIRST,
          itemKey: ITEM,
          name: `${FIRST}.pdf`,
        }),
        usage: { kept: FILES[FIRST]!.bytes.byteLength, notKept: 0 },
        outcome: m.keep_notice_done({ count: 1 }),
      });
    }),
);

it.effect(
  "leaves an item kept whose PDF is over the limit of a whole download, downloads nothing, and stops with the reason",
  () =>
    Effect.gen(function* () {
      serveR2();
      const downloads: string[] = [];
      const t = yield* keepWith({
        sources: [wholeSource(downloads, () => "over-size-limit")],
      });
      withGroupItem(t);
      const keep = someKeep(t.keep);
      yield* keep.keep(GROUP_ITEM);
      yield* groupSettled(keep);
      expect({
        status: keep.status(GROUP_ITEM),
        kept: t.device.get(KEPT_ITEMS_KEY),
        downloads,
        outcome: noticeText(t.notifier.notices.at(-1)!.messages.at(-1)!),
      }).toEqual({
        status: {
          kept: true,
          download: { state: "failed", reason: "over-size-limit" },
        },
        kept: [GROUP_ITEM],
        downloads: [],
        outcome: m.keep_stop_over_size({ limit: 20 }),
      });
    }),
);

it.effect(
  "asks Zotero storage for each file of an item just before its download, one file at a time",
  () =>
    Effect.gen(function* () {
      serveR2();
      const downloads: string[] = [];
      const log: string[] = [];
      const t = yield* keepWith({
        sources: [wholeSource(downloads, () => "file", log)],
      });
      t.library.items.set(GROUP_ITEM, 8);
      t.library.attachments.set(8, [
        pdf(FIRST, { groupID: 118, indexedKey: `${FIRST}g118` }),
        pdf(LATER, { groupID: 118, indexedKey: `${LATER}g118` }),
      ]);
      const keep = someKeep(t.keep);
      yield* keep.keep(GROUP_ITEM);
      yield* groupSettled(keep);
      expect({ log, status: keep.status(GROUP_ITEM) }).toEqual({
        log: [
          `locate ${FIRST}`,
          `download ${FIRST}`,
          `locate ${LATER}`,
          `download ${LATER}`,
        ],
        status: { kept: true, download: { state: "done", files: 2 } },
      });
    }),
);

it.effect(
  "downloads a file that was not the file the library names only once while the library names the same md5 and mtime, also at Retry, and again once they change",
  () =>
    Effect.gen(function* () {
      serveR2();
      const downloads: string[] = [];
      const t = yield* keepWith({
        sources: [wholeSource(downloads, () => "changed")],
      });
      withGroupItem(t);
      const named = { md5: FILES[FIRST]!.md5, mtime: 1, size: null };
      t.library.files.set(`${FIRST}g118`, named);
      const keep = someKeep(t.keep);
      const fillOnce = Effect.gen(function* () {
        const reads = t.library.fileReads;
        yield* PubSub.publish(t.events, { _tag: "changed" });
        yield* fireTriggers;
        const read = yield* until(() => t.library.fileReads > reads);
        yield* groupSettled(keep);
        return read;
      });

      yield* keep.keep(GROUP_ITEM);
      yield* groupSettled(keep);
      const first = [...downloads];
      const filled = yield* fillOnce;
      const afterFill = [...downloads];
      const menu = rowsOf(keep, GROUP_ITEM);
      yield* keep.keep(GROUP_ITEM);
      yield* groupSettled(keep);
      const afterRetry = [...downloads];
      const retryNotice = titles(t.notifier).at(-1);
      t.library.files.set(`${FIRST}g118`, { ...named, mtime: 2 });
      const changed = yield* fillOnce;

      expect({
        first,
        filled,
        afterFill,
        status: keep.status(GROUP_ITEM),
        menu,
        afterRetry,
        retryNotice,
        changed,
        afterChange: downloads,
      }).toEqual({
        first: [FIRST],
        filled: true,
        afterFill: [FIRST],
        status: {
          kept: true,
          download: { state: "failed", reason: "file-changed" },
        },
        menu: [
          { title: m.keep_menu_keep(), checked: true },
          { title: m.keep_menu_retry(), checked: false },
        ],
        afterRetry: [FIRST],
        retryNotice: m.keep_stop_file_changed(),
        changed: true,
        afterChange: [FIRST, FIRST],
      });
    }),
);

it.effect(
  "stops as store-failed when the store lacks part of a whole download after its write",
  () =>
    Effect.gen(function* () {
      serveR2();
      const downloads: string[] = [];
      const t = yield* keepWith({
        sources: [wholeSource(downloads)],
        store: (store) => ({ ...store, stage: () => Effect.void }),
      });
      withGroupItem(t);
      const keep = someKeep(t.keep);
      yield* keep.keep(GROUP_ITEM);
      yield* groupSettled(keep);
      expect({
        downloads,
        status: keep.status(GROUP_ITEM),
        notice: titles(t.notifier).at(-1),
      }).toEqual({
        downloads: [FIRST],
        status: {
          kept: true,
          download: { state: "failed", reason: "store-failed" },
        },
        notice: m.keep_stop_store_failed(),
      });
    }),
);

it.effect(
  "stops as device-full and says so when the device has no space left for a whole download",
  () =>
    Effect.gen(function* () {
      serveR2();
      const downloads: string[] = [];
      const t = yield* keepWith({
        sources: [wholeSource(downloads)],
        store: (store) => ({
          ...store,
          stage: () =>
            Effect.fail(
              StoreFailed.make({
                message: "QuotaExceededError: The quota has been exceeded.",
                errorName: "QuotaExceededError",
              }),
            ),
        }),
      });
      withGroupItem(t);
      const keep = someKeep(t.keep);
      yield* keep.keep(GROUP_ITEM);
      yield* groupSettled(keep);
      expect({
        status: keep.status(GROUP_ITEM),
        notice: titles(t.notifier).at(-1),
      }).toEqual({
        status: {
          kept: true,
          download: { state: "failed", reason: "device-full" },
        },
        notice: m.keep_stop_device_full(),
      });
    }),
);

/** A PDF on the user's WebDAV server, larger than a few ranges of the test. */
const DAV_PDF = bytesOf(300_000, 5);
const DAV_MD5 = Schema.decodeSync(Md5)(
  createHash("md5").update(DAV_PDF).digest("hex"),
);

const davWith = (options: DavStandOptions = {}) => {
  const dav = davStand(options);
  dav.files.set(`${FIRST}.zip`, zipOf([{ bytes: DAV_PDF }]));
  dav.files.set(`${FIRST}.prop`, propXml(DAV_MD5));
  return dav;
};

function davSource(dav: ReturnType<typeof davStand>): FileSyncSource {
  const webdav = makeWebDav(requestUrlHttpClient(dav.send), 64 * 1024);
  const access = {
    root: dav.root as WebDavRoot,
    user: Redacted.make("reader"),
    password: Redacted.make("s3cret pass"),
  };
  return {
    id: "webdav",
    shape: "whole",
    need: Effect.succeed(null),
    locate: ({ key }) =>
      webdav.locate(access, {
        key,
        linkMode: 0,
        file: { md5: DAV_MD5, size: null },
        name: `${key}.pdf`,
      }),
  };
}

it.effect(
  "stops a WebDAV item with the notice of the user's server when it cannot be reached, before or during the download",
  () =>
    Effect.gen(function* () {
      serveR2();
      const stops = yield* Effect.forEach(
        [{ offline: true }, { offlineFrom: 4 }],
        (options) =>
          Effect.gen(function* () {
            const t = yield* keepWith({
              sources: [davSource(davWith(options))],
              device: new Map([[FILE_SYNC_SOURCE_KEY, "webdav"]]),
            });
            const keep = someKeep(t.keep);
            yield* keep.keep(ITEM);
            yield* settled(keep);
            return {
              status: keep.status(ITEM),
              notice: titles(t.notifier).at(-1),
            };
          }),
        { concurrency: 1 },
      );
      const stop = {
        status: {
          kept: true,
          download: { state: "failed", reason: "webdav-offline" },
        },
        notice: m.keep_stop_webdav_offline(),
      };
      expect(stops).toEqual([stop, stop]);
    }),
);

it.effect(
  "keeps an item of My Library from the user's WebDAV server with the code of any whole source, and stores the file whole",
  () =>
    Effect.gen(function* () {
      serveR2();
      const dav = davWith();
      const t = yield* keepWith({
        sources: [davSource(dav)],
        device: new Map([[FILE_SYNC_SOURCE_KEY, "webdav"]]),
      });
      const keep = someKeep(t.keep);
      yield* keep.keep(ITEM);
      yield* settled(keep);
      const file = { md5: DAV_MD5, size: DAV_PDF.byteLength };
      const presence = yield* storedPresence(t.store, file, {
        attachmentKey: FIRST,
        itemKey: ITEM,
        name: `${FIRST}.pdf`,
      });
      const stored = yield* t.store.read(file, 0, DAV_PDF.byteLength);
      expect({
        status: keep.status(ITEM),
        presence,
        same: Option.map(stored, (read) =>
          Buffer.from(read).equals(Buffer.from(DAV_PDF)),
        ),
        ranged: dav.requests.filter(({ range }) => range !== null).length > 2,
      }).toEqual({
        status: { kept: true, download: { state: "done", files: 1 } },
        presence: [{ start: 0, end: DAV_PDF.byteLength }],
        same: Option.some(true),
        ranged: true,
      });
    }),
);
