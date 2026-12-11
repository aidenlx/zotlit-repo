// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, PubSub, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, vi } from "vitest";

import type { AccountApiFailed } from "@zotlit/account/core/api.ts";
import type { FileLocation } from "@zotlit/account/core/files.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import type { Attachment, Item } from "@zotlit/db";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { MemoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import { memoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import type { KeepStop } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import {
  KEPT_ITEMS_KEY,
  rangesToKeep,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import {
  AttachmentSpace,
  layerAttachmentSpace,
} from "@zotlit/plugin-services/obsidian/attachment-file/space.ts";
import type { FileMenuContext } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import { makeFileStore } from "@zotlit/plugin-services/worker/attachment-file/file-store.ts";
import { Md5 } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { AttachmentStore } from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { KeepOnDeviceShape } from "./keep-on-device.ts";
import {
  addKeepItems,
  KeepOnDevice,
  keepFileMenu,
  layerKeepOnDevice,
  stopNotice,
} from "./keep-on-device.ts";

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
}

const keepWith = Effect.fnUntraced(function* (stand: Stand = {}) {
  const notifier = testNotifier();
  const folder = stand.folder ?? memoryStoreFolder();
  const store = yield* makeFileStore(folder);
  const device = stand.device ?? new Map<string, unknown>();
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  const library = {
    items: new Map([[ITEM, ITEM_ID]]),
    attachments: new Map<number, Attachment[]>([[ITEM_ID, [pdf(FIRST)]]]),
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
      Layer.provide([
        notifier.layer,
        Layer.succeed(AttachmentStore, store),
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

it("titles the notice of each stop with its own message", () => {
  const actions = { signIn: () => {}, open: () => {} };
  const reasons: KeepStop[] = [
    "signed-out",
    "plan-required",
    "offline",
    "not-in-source",
    "several-files",
    "store-failed",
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
      group: [],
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

it.effect("shows nothing in a build with no ZotLit Cloud", () =>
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
      keep: Option.isNone(t.keep),
      itemMenu: itemMenu.items.length,
      fileMenu: fileMenu.items.length,
      reads: r2.asked.length,
    }).toEqual({ keep: true, itemMenu: 0, fileMenu: 0, reads: 0 });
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
