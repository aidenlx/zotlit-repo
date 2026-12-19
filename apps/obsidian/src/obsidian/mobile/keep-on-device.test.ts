// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Fiber,
  Option,
  PubSub,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";
import { afterEach, vi } from "vitest";

import { lineOrigins } from "@zotlit/cloud-contract/lines";
import { noticeContentOf } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";
import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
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
  rangesToKeep,
  storedPresence,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import { watchFile } from "@zotlit/plugin-services/core/attachment-file/stored-source.ts";
import type { WebDavRoot } from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import {
  makeWebDav,
  WEBDAV_FILE_LIMIT,
} from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import { WHOLE_FILE_LIMIT } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import {
  AttachmentSpace,
  layerAttachmentSpace,
} from "@zotlit/plugin-services/obsidian/attachment-file/space.ts";
import type { FileMenuContext } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import { makeFileStore } from "@zotlit/plugin-services/worker/attachment-file/file-store.ts";
import { entryName } from "@zotlit/plugin-services/worker/attachment-file/layout.ts";
import {
  Md5,
  SourceReadFailed,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import {
  AttachmentStore,
  StoreFailed,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";

import type { SourceFailure } from "./__fixtures__/file-sources.ts";
import {
  serveR2,
  otherSource,
  scriptedSource,
  SOURCE_FAILURES,
  storageSource,
  deviceWith,
} from "./__fixtures__/file-sources.ts";
import type { Stand, KeepLibrary } from "./__fixtures__/keep-stand.ts";
import {
  ITEM,
  FIRST,
  LATER,
  THIRD,
  NEW_FIRST,
  ITEM_ID,
  bytesOf,
  FILES,
  fileOf,
  currentFile,
  located,
  pdf,
  keepWith,
  fireTriggers,
  someKeep,
  stateWhen,
  settled,
  isKeptItem,
  keepToEnd,
  noticesShown,
  noticeShown,
  titles,
  rowsOf,
  DOWNLOAD_ROW,
  REMOVE_ROW,
  KEEP_ROW,
  KEPT_ROW,
  stopRow,
  until,
} from "./__fixtures__/keep-stand.ts";
import type { KeepOnDeviceShape } from "./keep-on-device.ts";
import { keepFileMenu, keepStopOf } from "./keep-on-device.ts";
import { stopNotice } from "./stop-notice.ts";

const OLD_MD5 = Schema.decodeSync(Md5)(
  createHash("md5").update(bytesOf(40, 9)).digest("hex"),
);

afterEach(() => {
  vi.unstubAllGlobals();
});

const stateOf = (keep: KeepOnDeviceShape) =>
  Effect.map(keep.watch(ITEM), (state) => state.kind);

const keepWithCurrentFile = keepWith({ current: [FIRST] });

const KEPT = { kind: "kept" };

const stoppedAs = (reason: KeepStop): unknown =>
  expect.objectContaining({ kind: "stopped", kept: true, reason });

const isWhole = (store: AttachmentStore["Service"], key: string) =>
  Effect.gen(function* () {
    const found = yield* store.find(key);
    if (Option.isNone(found)) return false;
    const presence = yield* storedPresence(
      store,
      found.value.file,
      found.value.owner,
    );
    return rangesToKeep(presence, found.value.file.size).length === 0;
  });

it.effect(
  "downloads and keeps an item when a stop and a new keep arrive in the same instant",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      r2.holdFrom = 2;
      const writes = { gate: null as Deferred.Deferred<void> | null };
      const t = yield* keepWith({
        current: [FIRST],
        store: (store) => ({
          ...store,
          stage: (file, offset, bytes) =>
            writes.gate === null
              ? store.stage(file, offset, bytes)
              : Deferred.await(writes.gate).pipe(
                  Effect.andThen(store.stage(file, offset, bytes)),
                  Effect.uninterruptible,
                ),
        }),
      });
      const keep = someKeep(t.keep);
      yield* keep.send(ITEM, "keep");
      yield* r2.requested(4);
      const gate = yield* Deferred.make<void>();
      writes.gate = gate;
      r2.holdFrom = Number.POSITIVE_INFINITY;
      r2.release();
      const both = yield* Effect.forkChild(
        Effect.all([keep.send(ITEM, "stop"), keep.send(ITEM, "keep")], {
          concurrency: "unbounded",
        }),
      );
      yield* TestClock.withLive(Effect.sleep("50 millis"));
      writes.gate = null;
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(both);
      yield* stateWhen(keep, isKeptItem);
      expect({
        whole: yield* isWhole(t.store, FIRST),
        keptItems: yield* t.store.keptItems,
      }).toEqual({ whole: true, keptItems: [ITEM] });
    }),
);

it.effect("keeps a PDF that Zotero adds to a kept item later", () =>
  Effect.gen(function* () {
    serveR2(fileOf);
    const t = yield* keepWith({ current: [FIRST, LATER] });
    const keep = someKeep(t.keep);

    yield* keepToEnd(t);
    const first = yield* isWhole(t.store, FIRST);
    t.library.attachments.set(ITEM_ID, [pdf(FIRST), pdf(LATER)]);
    yield* PubSub.publish(t.events, { _tag: "changed" });
    yield* fireTriggers;
    yield* keep.fill;
    const later = yield* isWhole(t.store, LATER);

    expect({ first, later, status: yield* keep.watch(ITEM) }).toEqual({
      first: true,
      later: true,
      status: KEPT,
    });
  }),
);

it.effect(
  "restores the kept items from the store even when device storage is empty",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      const folder = memoryStoreFolder();
      yield* Effect.scoped(
        Effect.gen(function* () {
          const t = yield* keepWith({ folder });
          yield* keepToEnd(t);
        }),
      );
      const before = r2.asked.length;
      const restarted = yield* keepWith({ folder, current: [FIRST] });
      const saved = yield* restarted.store.keptItems;
      const keep = someKeep(restarted.keep);
      yield* keep.fill;

      expect({
        saved,
        again: r2.asked.length - before,
        whole: yield* isWhole(restarted.store, FIRST),
        state: (yield* keep.watch(ITEM)).kind,
      }).toEqual({ saved: [ITEM], again: 0, whole: true, state: "kept" });
    }),
);

it.effect("retries a failed inventory read before keeping another item", () =>
  Effect.gen(function* () {
    serveR2(fileOf);
    const folder = memoryStoreFolder();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const t = yield* keepWith({ folder });
        yield* keepToEnd(t);
      }),
    );
    let reads = 0;
    const t = yield* keepWith({
      folder,
      store: (store) => ({
        ...store,
        keptItems: Effect.suspend(() => {
          reads += 1;
          if (reads > 1) return store.keptItems;
          return Effect.fail(StoreFailed.make({ message: "Read refused" }));
        }),
      }),
    });
    const keep = someKeep(t.keep);
    yield* keep.send("NEXT2345", "keep");
    const cleared = yield* t.store.evict({ kind: "clear" }, { open: [] });
    expect({
      reads,
      saved: yield* t.store.keptItems,
      whole: yield* isWhole(t.store, FIRST),
      freed: cleared.freed,
    }).toEqual({
      reads: 2,
      saved: [ITEM, "NEXT2345"],
      whole: true,
      freed: 0,
    });
  }),
);

it.effect("starts at zero after a partial write was refused", () =>
  Effect.gen(function* () {
    const { r2 } = serveR2(fileOf);
    const t = yield* keepWith();
    const file = { md5: FILES[FIRST]!.md5, size: 40 };
    yield* t.store.open(file, {
      attachmentKey: FIRST,
      itemKey: ITEM,
      name: "A.pdf",
    });
    yield* Effect.flip(
      t.store.write(file, 0, FILES[FIRST]!.bytes.slice(0, 16)),
    );

    yield* keepToEnd(t);

    expect({ asked: r2.asked, whole: yield* isWhole(t.store, FIRST) }).toEqual({
      asked: [
        `${FIRST} bytes=0-7`,
        `${FIRST} bytes=8-15`,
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
    const { r2 } = serveR2(fileOf);
    r2.holdFrom = 0;
    const t = yield* keepWithCurrentFile;
    const keep = someKeep(t.keep);

    yield* keep.send(ITEM, "keep");
    yield* r2.requested(2);
    const held = r2.asked.length;
    r2.release();
    yield* settled(keep);

    expect({ held, most: r2.most, state: yield* stateOf(keep) }).toEqual({
      held: 2,
      most: 2,
      state: "kept",
    });
  }),
);

it.effect(
  "stops a download at Cancel, leaves the item unkept, and a later keep starts again",
  () =>
    Effect.gen(function* () {
      const { r2, reopen } = serveR2(fileOf);
      r2.holdFrom = 2;
      const t = yield* keepWith();
      const keep = someKeep(t.keep);

      yield* keep.send(ITEM, "keep");
      yield* r2.requested(4);
      const running = yield* stateOf(keep);
      const progress = t.notifier.notices[0]!;
      const cancel = noticeContentOf(progress.messages.at(-1)).actions![0]!;
      cancel.run();
      yield* noticeShown(t, m.keep_notice_cancelled());
      r2.release();
      reopen();
      r2.holdFrom = Number.POSITIVE_INFINITY;
      const unkept = {
        keptItems: yield* t.store.keptItems,
        hidden: progress.hidden,
      };
      const asked = r2.asked.length;

      yield* keepToEnd(t);

      expect({
        running,
        cancel: cancel.label,
        unkept,
        notices: titles(t.notifier),
        resumed: r2.asked.slice(asked),
      }).toEqual({
        running: "downloading",
        cancel: m.modal_cancel(),
        unkept: { keptItems: [], hidden: true },
        notices: [
          m.keep_notice_downloading(),
          m.keep_notice_cancelled(),
          m.keep_notice_downloading(),
          m.keep_notice_done({ count: 1 }),
        ],
        resumed: [
          `${FIRST} bytes=0-7`,
          `${FIRST} bytes=8-15`,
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
    const { r2 } = serveR2(fileOf);
    const t = yield* keepWith(stand);
    t.account.plan = plan;
    const keep = someKeep(t.keep);

    yield* keepToEnd(t);

    expect({
      status: yield* keep.watch(ITEM),
      notice: titles(t.notifier).at(-1),
      locates: t.account.locates.length,
      reads: r2.asked.length,
    }).toEqual({
      status: stoppedAs(reason),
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
      const { r2 } = serveR2(fileOf);
      r2.offline = true;
      const t = yield* keepWithCurrentFile;
      const keep = someKeep(t.keep);

      yield* keepToEnd(t);
      r2.offline = false;
      const stopped = yield* keep.watch(ITEM);
      window.dispatchEvent(new Event("online"));
      yield* fireTriggers;
      yield* stateWhen(
        keep,
        (state) => state.kind === "downloading" || state.kind === "kept",
      );
      yield* settled(keep);

      expect({
        stopped,
        after: yield* keep.watch(ITEM),
        whole: yield* isWhole(t.store, FIRST),
      }).toEqual({
        stopped: stoppedAs("offline"),
        after: KEPT,
        whole: true,
      });
    }),
);

it.effect(
  "stops a kept download when ZotLit Cloud sends no byte of a range for 30 seconds, with a notice that asks for Download full PDF because no later minute while online starts it, keeps no part of that range, and Download full PDF downloads the rest",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      r2.stallAt = 1;
      const t = yield* keepWithCurrentFile;
      const keep = someKeep(t.keep);
      const file = { md5: FILES[FIRST]!.md5, size: 40 };
      const owner = { attachmentKey: FIRST, itemKey: ITEM, name: "A.pdf" };

      yield* keep.send(ITEM, "keep");
      yield* r2.requested(2);
      yield* TestClock.testClockWith((clock) =>
        Effect.gen(function* () {
          const at = clock.currentTimeMillisUnsafe() + 30_000;
          while (
            !clock.stateUnsafe().sleeps.some(([deadline]) => deadline === at)
          )
            yield* Effect.yieldNow;
        }),
      );
      yield* TestClock.adjust("30 seconds");
      yield* settled(keep);
      yield* noticesShown(t, 2);
      const stopped = yield* keep.watch(ITEM);
      const notice = titles(t.notifier).at(-1);
      const held = yield* t.store.open(file, owner);
      const stalled = r2.asked[1]!;
      const [stalledStart = 0, stalledLast = 0] = stalled
        .split("=")[1]!
        .split("-")
        .map(Number);
      const stalledEnd = stalledLast + 1;
      r2.stallAt = -1;
      const asked = r2.asked.length;
      yield* TestClock.adjust("10 minutes");
      const later = {
        asked: r2.asked.length - asked,
        status: yield* keep.watch(ITEM),
      };
      yield* keep.send(ITEM, "download");
      yield* stateWhen(keep, isKeptItem);

      expect({
        stopped,
        notice,
        later,
        stalledRangeHeld: held.some(
          ({ start, end }) => start < stalledEnd && end > stalledStart,
        ),
        again: r2.asked.slice(asked).includes(stalled),
        whole: yield* isWhole(t.store, FIRST),
      }).toEqual({
        stopped: stoppedAs("stalled"),
        notice: m.keep_stop_stalled(),
        later: { asked: 0, status: stopped },
        stalledRangeHeld: false,
        again: true,
        whole: true,
      });
    }),
);

it.effect(
  "replaces part of an older file when ZotLit Cloud holds a new one",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const old = { md5: OLD_MD5, size: 40 };
      yield* t.store.open(old, {
        attachmentKey: FIRST,
        itemKey: ITEM,
        name: "A.pdf",
      });
      yield* Effect.flip(t.store.write(old, 0, new Uint8Array(16)));

      yield* keepToEnd(t);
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
      const { r2 } = serveR2(fileOf);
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

      yield* keepToEnd(t);
      const stopped = {
        status: yield* keep.watch(ITEM),
        notice: titles(t.notifier).at(-1),
        found: yield* Effect.map(t.store.find(FIRST), (found) =>
          Option.isSome(found),
        ),
        old: yield* oldHeld,
        objects: [...new Set(r2.asked.map((asked) => asked.split(" ")[0]))],
      };
      const asked = r2.asked.length;
      t.library.files.set(FIRST, currentFile(NEW_FIRST));
      yield* PubSub.publish(t.events, { _tag: "changed" });
      yield* fireTriggers;
      yield* stateWhen(keep, isKeptItem);
      const found = yield* t.store.find(FIRST);
      const bytes = Option.isSome(found)
        ? yield* t.store.read(found.value.file, 0, found.value.file.size)
        : Option.none();

      expect({
        stopped,
        after: yield* keep.watch(ITEM),
        md5: Option.map(found, ({ file }) => file.md5),
        bytes: Option.getOrNull(bytes),
        objects: [
          ...new Set(r2.asked.slice(asked).map((a) => a.split(" ")[0])),
        ],
        old: yield* oldHeld,
      }).toEqual({
        stopped: {
          status: stoppedAs("failed"),
          notice: m.keep_stop_failed(),
          found: false,
          old: false,
          objects: [FIRST],
        },
        after: KEPT,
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
      const { r2 } = serveR2(fileOf);
      const t = yield* keepWith();
      t.account.plan = "signed-out";
      const file = { md5: FILES[FIRST]!.md5, size: 40 };
      yield* t.store.open(file, {
        attachmentKey: FIRST,
        itemKey: ITEM,
        name: "A.pdf",
      });
      t.library.files.set(FIRST, { ...file, mtime: 1_700_000_000_000 });
      yield* t.store.write(file, 0, FILES[FIRST]!.bytes);
      const keep = someKeep(t.keep);

      yield* keepToEnd(t);

      expect({
        status: yield* keep.watch(ITEM),
        locates: t.account.locates.length,
        reads: r2.asked.length,
      }).toEqual({
        status: KEPT,
        locates: 0,
        reads: 0,
      });
    }),
);

it.effect(
  "keeps PDF files that Zotero stores, and leaves out links and other files",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWithCurrentFile;
      t.library.attachments.set(ITEM_ID, [
        pdf(FIRST),
        pdf("LNKD2345", { linkMode: 2 }),
        pdf("HTML2345", { contentType: "text/html", path: "storage:a.html" }),
      ]);
      const keep = someKeep(t.keep);

      yield* keepToEnd(t);

      expect({
        status: yield* keep.watch(ITEM),
        locates: t.account.locates,
      }).toEqual({
        status: KEPT,
        locates: [FIRST],
      });
    }),
);

it.effect(
  "counts the bytes of all PDFs of the item, so its percentage never goes down",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith({ current: [FIRST, LATER, THIRD] });
      t.library.attachments.set(ITEM_ID, [pdf(FIRST), pdf(LATER), pdf(THIRD)]);
      const keep = someKeep(t.keep);

      yield* keepToEnd(t);
      const steps = t.notifier.notices[0]!.messages.map((message) => {
        const progress = noticeContentOf(message).progress;
        return typeof progress === "object"
          ? Math.floor((progress.value / progress.max) * 100)
          : 0;
      });

      expect({
        falls: steps.filter((percent, i) => i > 0 && percent < steps[i - 1]!),
        hundreds: steps.filter((percent) => percent === 100).length,
        status: yield* keep.watch(ITEM),
      }).toEqual({
        falls: [],
        hundreds: 1,
        status: KEPT,
      });
    }),
);

const percentsShown = ({
  notices,
}: Effect.Success<ReturnType<typeof keepWith>>["notifier"]) =>
  notices[0]!.messages.map((message) => {
    const { progress } = noticeContentOf(message);
    return typeof progress === "object"
      ? Math.floor((progress.value / progress.max) * 100)
      : null;
  });

it.effect(
  "shows each whole percent once while two ranges of a file arrive in pieces, and 100 only when the store holds the file",
  () =>
    Effect.gen(function* () {
      const bytes = bytesOf(3000, 3);
      const file = { ...fileOf(FIRST), bytes, md5: md5Of(bytes) };
      const { r2 } = serveR2(() => file);
      r2.pieceBytes = 10;
      const t = yield* keepWith({
        rangeBytes: 1500,
        locate: () =>
          Effect.succeed({
            kind: "located",
            file: {
              url: `https://r2.test/raw/${FIRST}`,
              expiresAt: Number.MAX_SAFE_INTEGER,
              size: file.bytes.byteLength,
              md5: file.md5,
              name: file.name,
            },
          }),
      });
      const keep = someKeep(t.keep);
      let changes = 0;
      yield* Effect.forkScoped(
        Stream.runForEach(keep.changes, () => Effect.sync(() => changes++)),
      );

      yield* keepToEnd(t);

      expect({
        requests: r2.asked.length,
        shown: percentsShown(t.notifier).filter((percent) => percent !== null),
        whole: yield* isWhole(t.store, FIRST),
      }).toEqual({
        requests: 2,
        shown: Array.from({ length: 101 }, (_, percent) => percent),
        whole: true,
      });
      expect(changes).toBeLessThan(110);
    }),
);

it.effect(
  "stands still at the bytes that arrived while a range stalls, and then stops as stalled",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      r2.stallAt = 0;
      const t = yield* keepWith({ rangeBytes: 40 });
      const keep = someKeep(t.keep);
      yield* keep.send(ITEM, "keep");
      yield* stateWhen(
        keep,
        (state) =>
          state.kind === "downloading" &&
          [...state.files.values()].some(
            (file) => file.state === "running" && file.done > 0,
          ),
      );
      const arrived = yield* rowsOf(keep);
      yield* TestClock.adjust("29 seconds");
      const waiting = yield* rowsOf(keep);
      yield* TestClock.adjust("1 second");
      yield* settled(keep);

      expect({ arrived, waiting, ended: yield* keep.watch(ITEM) }).toEqual({
        arrived: [stopRow(50), REMOVE_ROW, KEPT_ROW],
        waiting: [stopRow(50), REMOVE_ROW, KEPT_ROW],
        ended: stoppedAs("stalled"),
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

it("names no ZotLit Cloud when a WebDAV ZIP holds several files", () => {
  const { title } = stopNotice(
    keepStopOf("webdav", { kind: "several-files" }),
    { signIn: () => {}, open: () => {} },
  );
  expect(title).not.toContain("ZotLit Cloud");
});

it("opens the billing page of the cloud line from the plan action of a stop", () => {
  const opened: string[] = [];
  stopNotice("plan-required", {
    signIn: () => {},
    open: (url) => opened.push(url),
  }).actions?.[0]?.run();
  expect(opened).toEqual([lineOrigins("beta").pricingUrl]);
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

it.effect("gives the menu entries of each state of a kept item", () =>
  Effect.gen(function* () {
    const { r2, reopen } = serveR2(fileOf);
    const t = yield* keepWithCurrentFile;
    const keep = someKeep(t.keep);
    const unkept = yield* rowsOf(keep);
    r2.holdFrom = 2;
    yield* keep.send(ITEM, "keep");
    yield* r2.requested(4);
    const running = yield* rowsOf(keep);
    r2.offline = true;
    r2.release();
    yield* noticesShown(t, 2);
    const failed = yield* rowsOf(keep);
    r2.offline = false;
    reopen();
    r2.holdFrom = Number.POSITIVE_INFINITY;
    yield* keepToEnd(t, ITEM, "download");
    const done = yield* rowsOf(keep);

    expect({
      unkept,
      running,
      failed,
      done,
      group: yield* rowsOf(keep, "OTHR2345g118"),
    }).toEqual({
      unkept: [DOWNLOAD_ROW, KEEP_ROW],
      running: [stopRow(40), REMOVE_ROW, KEPT_ROW],
      failed: [DOWNLOAD_ROW, KEPT_ROW],
      done: [REMOVE_ROW, KEPT_ROW],
      group: [DOWNLOAD_ROW, KEEP_ROW],
    });
  }),
);

it.effect(
  "downloads an item at Download full PDF without keeping it, so the space limit can remove its files",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWithCurrentFile;
      const keep = someKeep(t.keep);
      yield* keepToEnd(t, ITEM, "download");
      const downloaded = {
        state: yield* keep.watch(ITEM),
        notices: titles(t.notifier),
        keptItems: yield* t.store.keptItems,
        whole: yield* isWhole(t.store, FIRST),
      };
      const evicted = yield* t.store.evict(
        { kind: "fit", limit: 0 },
        { open: [] },
      );

      expect({ downloaded, freed: evicted.freed }).toEqual({
        downloaded: {
          state: { kind: "downloaded" },
          notices: [
            m.keep_notice_downloading(),
            m.keep_notice_done({ count: 1 }),
          ],
          keptItems: [],
          whole: true,
        },
        freed: FILES[FIRST]!.bytes.byteLength,
      });
    }),
);

it.effect(
  "removes the files of a kept item at Remove from this device and stops keeping it",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      yield* keepToEnd(t);
      yield* keep.send(ITEM, "remove");
      const found = yield* t.store.find(FIRST);

      expect({
        state: yield* keep.watch(ITEM),
        found: Option.isSome(found),
        keptItems: yield* t.store.keptItems,
        menu: yield* rowsOf(keep),
      }).toEqual({
        state: { kind: "cloud", held: "none" },
        found: false,
        keptItems: [],
        menu: [DOWNLOAD_ROW, KEEP_ROW],
      });
    }),
);

it.effect(
  "leaves a PDF that a tab shows at Remove from this device, says to close the tab first, and removes it at the next Remove from this device after the tab closes",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWithCurrentFile;
      const keep = someKeep(t.keep);
      yield* keepToEnd(t);
      t.open.push(FIRST);
      yield* keep.send(ITEM, "remove");
      const open = {
        state: yield* keep.watch(ITEM),
        notice: titles(t.notifier).at(-1),
        whole: yield* isWhole(t.store, FIRST),
        keptItems: yield* t.store.keptItems,
      };
      t.open.length = 0;
      yield* keep.send(ITEM, "remove");
      const found = yield* t.store.find(FIRST);

      expect({
        open,
        closed: yield* keep.watch(ITEM),
        found: Option.isSome(found),
      }).toEqual({
        open: {
          state: { kind: "downloaded" },
          notice: m.keep_notice_remove_open(),
          whole: true,
          keptItems: [],
        },
        closed: { kind: "cloud", held: "none" },
        found: false,
      });
    }),
);

it.effect.each(["disk damage", "a new digest", "a missing digest"])(
  "offers Download full PDF again after %s",
  (change) =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWithCurrentFile;
      const keep = someKeep(t.keep);
      yield* keepToEnd(t, ITEM, "download");
      const before = yield* rowsOf(keep);
      expect(before).not.toContainEqual(DOWNLOAD_ROW);
      if (change === "disk damage") {
        const found = yield* t.store.find(FIRST);
        const { file, owner } = Option.getOrThrow(found);
        const name = entryName({ kind: "data", md5: file.md5 });
        const opened = yield* t.folder.open(name, "existing");
        const data = Option.getOrThrow(opened);
        data.write(Uint8Array.of(177), { at: 0 });
        data.flush();
        data.close();
        const presence = yield* storedPresence(t.store, file, owner);
        expect(presence).toEqual([]);
      } else {
        if (change === "a new digest")
          t.library.files.set(FIRST, {
            mtime: 2,
            size: null,
            md5: FILES[NEW_FIRST]!.md5,
          });
        else t.library.files.delete(FIRST);
        yield* PubSub.publish(t.events, { _tag: "changed" });
      }
      yield* TestClock.withLive(
        stateWhen(keep, (state) => state.kind !== "downloaded").pipe(
          Effect.timeoutOption("2 seconds"),
        ),
      );
      const after = yield* rowsOf(keep);
      expect(after).toContainEqual(DOWNLOAD_ROW);
      if (change === "disk damage") {
        yield* keepToEnd(t, ITEM, "download");
        const repaired = yield* rowsOf(keep);
        expect(repaired).not.toContainEqual(DOWNLOAD_ROW);
      }
    }),
);

it.effect(
  "takes an item as downloaded only while the device holds each of its PDFs whole, so a PDF that Zotero adds brings Download full PDF back",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWithCurrentFile;
      const keep = someKeep(t.keep);
      yield* keepToEnd(t, ITEM, "download");
      const one = yield* rowsOf(keep);
      t.library.attachments.set(ITEM_ID, [pdf(FIRST), pdf(LATER)]);
      yield* PubSub.publish(t.events, { _tag: "changed" });
      yield* TestClock.withLive(
        stateWhen(keep, (state) => state.kind !== "downloaded").pipe(
          Effect.timeoutOption("2 seconds"),
        ),
      );

      expect({
        one,
        two: yield* keep.watch(ITEM),
        menu: yield* rowsOf(keep),
      }).toEqual({
        one: [REMOVE_ROW, KEEP_ROW],
        two: { kind: "cloud", held: "partial" },
        menu: [DOWNLOAD_ROW, REMOVE_ROW, KEEP_ROW],
      });
    }),
);

it.effect(
  "downloads again at the next fill a Download full PDF that stopped, and leaves the item not kept",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      r2.offline = true;
      const t = yield* keepWithCurrentFile;
      const keep = someKeep(t.keep);
      yield* keepToEnd(t, ITEM, "download");
      const stopped = yield* keep.watch(ITEM);
      r2.offline = false;
      window.dispatchEvent(new Event("online"));
      yield* fireTriggers;
      yield* TestClock.withLive(
        stateWhen(keep, (state) => state.kind === "downloaded").pipe(
          Effect.timeoutOption("2 seconds"),
        ),
      );

      expect({
        stopped,
        after: yield* keep.watch(ITEM),
        whole: yield* isWhole(t.store, FIRST),
        keptItems: yield* t.store.keptItems,
      }).toEqual({
        stopped: {
          kind: "stopped",
          kept: false,
          reason: "offline",
          held: "none",
        },
        after: { kind: "downloaded" },
        whole: true,
        keptItems: [],
      });
    }),
);

it.effect(
  "stops a download at Remove from this device once a byte is on the device, removes the bytes and stops keeping the item",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      r2.holdFrom = 2;
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      yield* keep.send(ITEM, "keep");
      yield* r2.requested(4);
      const running = yield* rowsOf(keep);
      yield* keep.send(ITEM, "remove");
      const found = yield* t.store.find(FIRST);

      expect({
        running,
        state: yield* keep.watch(ITEM),
        found: Option.isSome(found),
        keptItems: yield* t.store.keptItems,
        menu: yield* rowsOf(keep),
      }).toEqual({
        running: [stopRow(40), REMOVE_ROW, KEPT_ROW],
        state: { kind: "cloud", held: "none" },
        found: false,
        keptItems: [],
        menu: [DOWNLOAD_ROW, KEEP_ROW],
      });
    }),
);

it.effect.each(["keep", "unkeep"] as const)(
  "shows a failed %s and leaves the previous state in place",
  (command) =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith({
        store: (store) => ({
          ...store,
          setKept: (key, keep) =>
            keep === (command === "keep")
              ? Effect.fail(StoreFailed.make({ message: "Write refused" }))
              : store.setKept(key, keep),
        }),
      });
      const keep = someKeep(t.keep);
      if (command === "unkeep") yield* keepToEnd(t);
      const before = yield* keep.watch(ITEM);
      yield* keep.send(ITEM, command);
      expect({
        state: yield* keep.watch(ITEM),
        saved: yield* t.store.keptItems,
        notice: titles(t.notifier).at(-1),
      }).toEqual({
        state: before,
        saved: command === "keep" ? [] : [ITEM],
        notice: m.keep_stop_store_failed(),
      });
    }),
);

it.effect(
  "runs the commands of an item one at a time, so a stop that comes while a keep saves the kept set leaves the item not kept on the device",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      r2.holdFrom = 0;
      const saving = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      const t = yield* keepWith({
        store: (store) => ({
          ...store,
          setKept: (key, kept) =>
            Effect.gen(function* () {
              if (kept) {
                yield* Deferred.succeed(saving, undefined);
                yield* Deferred.await(gate);
              }
              yield* store.setKept(key, kept);
            }),
        }),
      });
      const keep = someKeep(t.keep);
      const keeping = yield* Effect.forkChild(keep.send(ITEM, "keep"));
      yield* Deferred.await(saving);
      const pending = yield* keep.watch(ITEM);
      expect(pending.kind).toBe("cloud");
      const stopping = yield* Effect.forkChild(keep.send(ITEM, "stop"), {
        startImmediately: true,
      });
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(keeping);
      yield* Fiber.join(stopping);

      expect({
        state: (yield* keep.watch(ITEM)).kind,
        keptItems: yield* t.store.keptItems,
      }).toEqual({ state: "cloud", keptItems: [] });
    }),
);

it.effect("answers the item menu of the Library View with the same rows", () =>
  Effect.gen(function* () {
    serveR2(fileOf);
    const t = yield* keepWith();
    const menu = new Menu();
    t.workspace.trigger("zotlit:item-menu", menu, {
      source: "library-view",
      indexedKey: ITEM,
    });
    expect(menu.items.map((item) => item.title)).toEqual([
      m.keep_menu_download(),
      m.keep_menu_keep(),
    ]);
  }),
);

it.effect(
  "offers Keep from Zotero storage in a build with no ZotLit Cloud",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      const t = yield* keepWith({ cloud: false });
      const itemMenu = new Menu();
      t.workspace.trigger("zotlit:item-menu", itemMenu, {
        source: "library-view",
        indexedKey: ITEM,
      });
      const fileMenu = new Menu();
      keepFileMenu(t.keep, { runSync: Effect.runSync, runAndForget: () => {} })(
        fileMenu as never,
        stubService<FileMenuContext>("FileMenuContext", { itemKey: ITEM }),
      );

      expect({
        keep: Option.isSome(t.keep),
        itemMenu: itemMenu.items.map((item) => item.title),
        fileMenu: fileMenu.items.map((item) => item.title),
        reads: r2.asked.length,
      }).toEqual({
        keep: true,
        itemMenu: [m.keep_menu_download(), m.keep_menu_keep()],
        fileMenu: [m.keep_menu_download(), m.keep_menu_keep()],
        reads: 0,
      });
    }),
);

it.effect(
  "keeps the part of a file that a Keep download is filling out of a clear of files that are not kept",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      r2.holdFrom = 2;
      const t = yield* keepWithCurrentFile;
      const keep = someKeep(t.keep);
      yield* keep.send(ITEM, "keep");
      yield* r2.requested(4);
      const space = yield* Effect.map(AttachmentSpace, (found) =>
        Option.getOrThrow(found),
      ).pipe(
        Effect.provide(layerAttachmentSpace(Effect.succeed([]))),
        Effect.provideService(AttachmentStore, t.store),
        Effect.provide(layerDeviceStorageFrom(t.device)),
      );
      const cleared = yield* space.clear;
      r2.release();
      yield* settled(keep);
      expect({
        freed: cleared.freed,
        kept: cleared.usage.kept > 0,
        state: yield* stateOf(keep),
        whole: yield* isWhole(t.store, FIRST),
      }).toEqual({ freed: 0, kept: true, state: "kept", whole: true });
    }),
);

it.effect(
  "repairs the owner record that an older build wrote with the attachment key, so a clear leaves the kept file",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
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
      const t = yield* keepWith({ folder, current: [FIRST] });
      const keep = someKeep(t.keep);
      yield* keepToEnd(t);
      const cleared = yield* t.store.evict({ kind: "clear" }, { open: [] });
      expect({
        state: yield* stateOf(keep),
        freed: cleared.freed,
        whole: yield* isWhole(t.store, FIRST),
      }).toEqual({ state: "kept", freed: 0, whole: true });
    }),
);

it.effect(
  "leaves stored files when the file sync source changes, and the next fill asks the new source for what the store lacks",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      const asked: string[] = [];
      const device = new MemoryDeviceStorage();
      const t = yield* keepWith({
        device,
        sources: [otherSource(asked, fileOf)],
      });
      const keep = someKeep(t.keep);
      yield* keepToEnd(t);
      const fromCloud = [...t.account.locates];
      const fetched = r2.asked.length;

      device.saveLocalStorage(FILE_SYNC_SOURCE_KEY, "webdav");
      t.library.files.set(FIRST, {
        md5: FILES[FIRST]!.md5,
        size: 40,
        mtime: 1_700_000_000_000,
      });
      const firstAfterChange = yield* isWhole(t.store, FIRST);
      t.library.attachments.set(ITEM_ID, [pdf(FIRST), pdf(LATER)]);
      yield* PubSub.publish(t.events, { _tag: "changed" });
      yield* fireTriggers;
      yield* keep.fill;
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

function wholeSource(
  downloads: string[],
  answer: (key: string) => "file" | "over-size-limit" | "changed" = () =>
    "file",
  log: string[] = [],
): FileSyncSource {
  return storageSource(fileOf, {
    overSize: (key) => answer(key) === "over-size-limit",
    download: (key) =>
      answer(key) === "changed"
        ? Effect.fail(
            SourceReadFailed.make({
              reason: "changed",
              message: "not the file the library names",
            }),
          )
        : Effect.succeed(FILES[key]!.bytes),
    onLocate: (key) => {
      log.push(`locate ${key}`);
    },
    onDownload: (key) => {
      downloads.push(key);
      log.push(`download ${key}`);
    },
  });
}

const GROUP_ITEM = `${ITEM}g118`;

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
      const { r2 } = serveR2(fileOf);
      const downloads: string[] = [];
      const t = yield* keepWith({ sources: [wholeSource(downloads)] });
      t.library.files.set(`${FIRST}g118`, currentFile(FIRST));
      withGroupItem(t);
      const keep = someKeep(t.keep);
      yield* keepToEnd(t, GROUP_ITEM);
      const found = yield* t.store.find(FIRST);
      const usage = yield* t.store.usage;
      expect({
        status: yield* keep.watch(GROUP_ITEM),
        kept: yield* t.store.keptItems,
        downloads,
        r2: r2.asked,
        owner: Option.map(found, ({ owner }) => owner),
        usage,
        outcome: noticeText(t.notifier.notices.at(-1)!.messages.at(-1)!),
      }).toEqual({
        status: KEPT,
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

it.effect("removes the files of a group item at Remove from this device", () =>
  Effect.gen(function* () {
    serveR2(fileOf);
    const t = yield* keepWith({ sources: [wholeSource([])] });
    withGroupItem(t);
    const keep = someKeep(t.keep);
    yield* keepToEnd(t, GROUP_ITEM);
    yield* keep.send(GROUP_ITEM, "remove");
    const found = yield* t.store.find(FIRST);

    expect({
      state: yield* keep.watch(GROUP_ITEM),
      found: Option.isSome(found),
      notice: titles(t.notifier).at(-1),
      keptItems: yield* t.store.keptItems,
    }).toEqual({
      state: { kind: "cloud", held: "none" },
      found: false,
      notice: m.keep_notice_done({ count: 1 }),
      keptItems: [],
    });
  }),
);

it.effect(
  "leaves an item kept whose PDF is over the limit of a whole download, downloads nothing, and stops with the reason",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const downloads: string[] = [];
      const t = yield* keepWith({
        sources: [wholeSource(downloads, () => "over-size-limit")],
      });
      withGroupItem(t);
      const keep = someKeep(t.keep);
      yield* keepToEnd(t, GROUP_ITEM);
      expect({
        status: yield* keep.watch(GROUP_ITEM),
        kept: yield* t.store.keptItems,
        downloads,
        outcome: noticeText(t.notifier.notices.at(-1)!.messages.at(-1)!),
      }).toEqual({
        status: stoppedAs("over-size-limit"),
        kept: [GROUP_ITEM],
        downloads: [],
        outcome: m.keep_stop_over_size({ limit: 20 }),
      });
    }),
);

it.effect(
  "asks Zotero storage for each file of an item just before its download, as the address it answers expires within a minute, one file at a time",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const downloads: string[] = [];
      const log: string[] = [];
      const t = yield* keepWith({
        sources: [wholeSource(downloads, () => "file", log)],
      });
      for (const key of [FIRST, LATER])
        t.library.files.set(`${key}g118`, currentFile(key));
      t.library.items.set(GROUP_ITEM, 8);
      t.library.attachments.set(8, [
        pdf(FIRST, { groupID: 118, indexedKey: `${FIRST}g118` }),
        pdf(LATER, { groupID: 118, indexedKey: `${LATER}g118` }),
      ]);
      const keep = someKeep(t.keep);
      yield* keepToEnd(t, GROUP_ITEM);
      expect({ log, status: yield* keep.watch(GROUP_ITEM) }).toEqual({
        log: [
          `locate ${FIRST}`,
          `download ${FIRST}`,
          `locate ${LATER}`,
          `download ${LATER}`,
        ],
        status: KEPT,
      });
    }),
);

it.effect(
  "downloads a file that was not the file the library names only once while the library names the same md5 and mtime, also at Download full PDF, and again once they change",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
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
        const ran = yield* stateWhen(
          keep,
          (state) => state.kind === "downloading" && state.kept,
          GROUP_ITEM,
        ).pipe(Effect.forkChild({ startImmediately: true }));
        yield* PubSub.publish(t.events, { _tag: "changed" });
        yield* fireTriggers;
        yield* Fiber.join(ran);
        yield* settled(keep, GROUP_ITEM);
        return t.library.fileReads > reads;
      });

      yield* keepToEnd(t, GROUP_ITEM);
      const first = [...downloads];
      const filled = yield* fillOnce;
      const afterFill = [...downloads];
      const menu = yield* rowsOf(keep, GROUP_ITEM);
      yield* keepToEnd(t, GROUP_ITEM, "download");
      const afterRetry = [...downloads];
      const retryNotice = titles(t.notifier).at(-1);
      t.library.files.set(`${FIRST}g118`, { ...named, mtime: 2 });
      const changed = yield* fillOnce;

      expect({
        first,
        filled,
        afterFill,
        status: yield* keep.watch(GROUP_ITEM),
        menu,
        afterRetry,
        retryNotice,
        changed,
        afterChange: downloads,
      }).toEqual({
        first: [FIRST],
        filled: true,
        afterFill: [FIRST],
        status: stoppedAs("file-changed"),
        menu: [DOWNLOAD_ROW, KEPT_ROW],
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
      serveR2(fileOf);
      const downloads: string[] = [];
      const t = yield* keepWith({
        sources: [wholeSource(downloads)],
        store: (store) => ({ ...store, stage: () => Effect.void }),
      });
      withGroupItem(t);
      const keep = someKeep(t.keep);
      yield* keepToEnd(t, GROUP_ITEM);
      expect({
        downloads,
        status: yield* keep.watch(GROUP_ITEM),
        notice: titles(t.notifier).at(-1),
      }).toEqual({
        downloads: [FIRST],
        status: stoppedAs("store-failed"),
        notice: m.keep_stop_store_failed(),
      });
    }),
);

it.effect(
  "stops as device-full and says so when the device has no space left for a whole download",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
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
      yield* keepToEnd(t, GROUP_ITEM);
      expect({
        status: yield* keep.watch(GROUP_ITEM),
        notice: titles(t.notifier).at(-1),
      }).toEqual({
        status: stoppedAs("device-full"),
        notice: m.keep_stop_device_full(),
      });
    }),
);

it.effect(
  "logs the store failure that stopped a download, with the handles of the store open",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const refused = StoreFailed.make({
        message:
          "1-1.part did not open with 251 handles of the store open: UnknownError: Invalid platform file handle",
        errorName: "UnknownError",
      });
      const t = yield* keepWith({
        sources: [wholeSource([])],
        store: (store) => ({ ...store, stage: () => Effect.fail(refused) }),
      });
      withGroupItem(t);
      const keep = someKeep(t.keep);
      using logs = captureLogRecords("warning");
      yield* keepToEnd(t, GROUP_ITEM);
      expect({
        status: yield* keep.watch(GROUP_ITEM),
        logs: logs.records.filter(
          ({ properties }) => properties["error"] === refused,
        ),
      }).toMatchObject({
        status: stoppedAs("store-failed"),
        logs: [
          {
            level: "warning",
            rawMessage:
              "The attachment store failed, so Keep on this device stopped",
          },
        ],
      });
    }),
);

/** A PDF on the user's WebDAV server, larger than a few ranges of the test. */
const DAV_PDF = bytesOf(300_000, 5);
const md5Of = (bytes: Uint8Array) =>
  Schema.decodeSync(Md5)(createHash("md5").update(bytes).digest("hex"));
const DAV_MD5 = md5Of(DAV_PDF);

const davWith = (options: DavStandOptions = {}, pdf = DAV_PDF) => {
  const dav = davStand(options);
  dav.files.set(`${FIRST}.zip`, zipOf([{ bytes: pdf }]));
  dav.files.set(`${FIRST}.prop`, propXml(md5Of(pdf)));
  return dav;
};

function davSource(
  dav: ReturnType<typeof davStand>,
  md5 = DAV_MD5,
): FileSyncSource {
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
        file: { md5, size: null },
        name: `${key}.pdf`,
      }),
  };
}

it.effect(
  "stops a WebDAV item with the notice of the user's server when it cannot be reached, before or during the download",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const stops = yield* Effect.forEach(
        [{ offline: true }, { offlineFrom: 4 }],
        (options) =>
          Effect.gen(function* () {
            const t = yield* keepWith({
              sources: [davSource(davWith(options))],
              device: deviceWith([[FILE_SYNC_SOURCE_KEY, "webdav"]]),
            });
            const keep = someKeep(t.keep);
            yield* keepToEnd(t);
            return {
              status: yield* keep.watch(ITEM),
              notice: titles(t.notifier).at(-1),
            };
          }),
        { concurrency: 1 },
      );
      const stop = {
        status: stoppedAs("webdav-offline"),
        notice: m.keep_stop_webdav_offline(),
      };
      expect(stops).toEqual([stop, stop]);
    }),
);

it.effect(
  "keeps an item of My Library from the user's WebDAV server with the code of any whole source, and stores the file whole",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const dav = davWith();
      const t = yield* keepWith({
        sources: [davSource(dav)],
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, "webdav"]]),
      });
      t.library.files.set(FIRST, { md5: DAV_MD5, mtime: 1, size: null });
      const keep = someKeep(t.keep);
      yield* keepToEnd(t);
      const file = { md5: DAV_MD5, size: DAV_PDF.byteLength };
      const presence = yield* storedPresence(t.store, file, {
        attachmentKey: FIRST,
        itemKey: ITEM,
        name: `${FIRST}.pdf`,
      });
      const stored = yield* t.store.read(file, 0, DAV_PDF.byteLength);
      expect({
        status: yield* keep.watch(ITEM),
        presence,
        same: Option.map(stored, (read) =>
          Buffer.from(read).equals(Buffer.from(DAV_PDF)),
        ),
        ranged: dav.requests.filter(({ range }) => range !== null).length > 2,
      }).toEqual({
        status: KEPT,
        presence: [{ start: 0, end: DAV_PDF.byteLength }],
        same: Option.some(true),
        ranged: true,
      });
    }),
);

it.effect(
  "shows no percentage before the first byte of each source, and then a rising one that never says 0",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      r2.pieceBytes = 4;
      const large = bytesOf(5 * 1024 * 1024, 5);
      const stepsOf = Effect.fnUntraced(function* (
        stored: number,
        stand: Stand = {},
      ) {
        const t = yield* keepWith(stand);
        const file = { md5: FILES[FIRST]!.md5, size: 40 };
        if (stored > 0) {
          yield* t.store.open(file, {
            attachmentKey: FIRST,
            itemKey: ITEM,
            name: "A.pdf",
          });
          yield* Effect.flip(
            t.store.write(file, 0, FILES[FIRST]!.bytes.slice(0, stored)),
          );
        }
        yield* keepToEnd(t);
        const shown = percentsShown(t.notifier);
        return shown.filter((percent, i) => percent !== shown[i - 1]);
      });

      expect({
        zotlitCloud: yield* stepsOf(0),
        resumed: yield* stepsOf(16),
        zoteroStorage: yield* stepsOf(0, {
          sources: [storageSource(fileOf)],
          device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
        }),
        webdav: yield* stepsOf(0, {
          sources: [davSource(davWith({}, large), md5Of(large))],
          device: deviceWith([[FILE_SYNC_SOURCE_KEY, "webdav"]]),
        }),
      }).toEqual({
        zotlitCloud: [null, 10, 20, 30, 40, 50, 60, 70, 80, 90, 97, 100],
        resumed: [null, 10, 20, 30, 40, 50, 60, 70, 80, 90, 97, 100],
        zoteroStorage: [null, 97, 100],
        webdav: [null, 40, 80, 99, 100],
      });
    }),
);

const OFFLINE_LOCATION = {
  kind: "unavailable",
  reason: { kind: "offline" },
} as const;

const KEPT_OLD = bytesOf(40, 9);
const KEPT_OLD_FILE = { md5: OLD_MD5, size: KEPT_OLD.byteLength };

type KeepSource = "zotlit-cloud" | "zotero-storage" | "webdav";

const KEEP_SOURCES: KeepSource[] = ["zotlit-cloud", "zotero-storage", "webdav"];

const unreachable: FileSyncSource["locate"] = () =>
  Effect.succeed(OFFLINE_LOCATION);

const keepSource = (kind: KeepSource, online: boolean) => {
  const { r2 } = serveR2(fileOf);
  switch (kind) {
    case "zotlit-cloud":
      return {
        stand: online ? {} : { locate: () => Effect.succeed(OFFLINE_LOCATION) },
        current: FILES[FIRST]!,
        sent: (t: { readonly account: { readonly locates: string[] } }) =>
          t.account.locates.length + r2.asked.length,
      };
    case "zotero-storage": {
      const log: string[] = [];
      const source = wholeSource([], () => "file", log);
      return {
        stand: {
          device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotero-storage"]]),
          sources: [online ? source : { ...source, locate: unreachable }],
        },
        current: FILES[FIRST]!,
        sent: () => log.length,
      };
    }
    case "webdav": {
      const dav = davWith(online ? {} : { offline: true });
      return {
        stand: {
          device: deviceWith([[FILE_SYNC_SOURCE_KEY, "webdav"]]),
          sources: [davSource(dav)],
        },
        current: { md5: DAV_MD5, bytes: DAV_PDF },
        sent: () => dav.requests.length,
      };
    }
  }
};

const keepStored = (
  kind: KeepSource,
  {
    stored,
    named,
    online = true,
  }: {
    readonly stored: "old" | "current";
    readonly named: "current" | null;
    readonly online?: boolean;
  },
) =>
  Effect.gen(function* () {
    const source = keepSource(kind, online);
    const { md5, bytes: currentBytes } = source.current;
    const t = yield* keepWith(source.stand);
    const [file, bytes] =
      stored === "old"
        ? [KEPT_OLD_FILE, KEPT_OLD]
        : [{ md5, size: currentBytes.byteLength }, currentBytes];
    yield* t.store.open(file, {
      attachmentKey: FIRST,
      itemKey: ITEM,
      name: "A.pdf",
    });
    yield* t.store.write(file, 0, bytes);
    if (named === "current")
      t.library.files.set(FIRST, {
        md5,
        mtime: 1_700_000_000_000,
        size: null,
      });
    yield* keepToEnd(t);
    const found = yield* t.store.find(FIRST);
    const old = yield* t.store.read(KEPT_OLD_FILE, 0, 8);
    return {
      sent: source.sent(t),
      size: currentBytes.byteLength,
      seen: {
        status: yield* someKeep(t.keep).watch(ITEM),
        stored: Option.map(found, ({ file: held }) =>
          held.md5 === md5 ? "current" : held.md5,
        ),
        whole: yield* isWhole(t.store, FIRST),
        old: Option.isSome(old),
        usage: yield* t.store.usage,
      },
    };
  });

it.effect.each(KEEP_SOURCES)(
  "rechecks %s when the library cannot confirm the stored digest",
  (kind) =>
    Effect.gen(function* () {
      const same = yield* keepStored(kind, {
        stored: "current",
        named: "current",
      });
      const unnamed = yield* keepStored(kind, { stored: "old", named: null });
      expect(same.sent).toBe(0);
      expect(unnamed.sent).toBeGreaterThan(0);
      expect(same.seen.status).toEqual(KEPT);
      expect(unnamed.seen.status).toEqual({
        kind: "cloud",
        held: "partial",
        kept: true,
      });
      for (const { seen, size } of [same, unnamed])
        expect(seen).toMatchObject({
          stored: Option.some("current"),
          whole: true,
          old: false,
          usage: { kept: size, notKept: 0 },
        });
    }),
);

it.effect.each(KEEP_SOURCES)(
  "replaces a whole kept file with the newer one that %s holds when the online library names its md5",
  (kind) =>
    Effect.gen(function* () {
      const newer = yield* keepStored(kind, {
        stored: "old",
        named: "current",
      });
      expect(newer.sent).toBeGreaterThan(0);
      expect(newer.seen).toEqual({
        status: KEPT,
        stored: Option.some("current"),
        whole: true,
        old: false,
        usage: { kept: newer.size, notKept: 0 },
      });
    }),
);

it.effect.each(KEEP_SOURCES)(
  "reports Keep as stopped when %s cannot be reached for the newer file",
  (kind) =>
    Effect.gen(function* () {
      const { seen } = yield* keepStored(kind, {
        stored: "old",
        named: "current",
        online: false,
      });
      expect(seen).toEqual({
        status: {
          kind: "stopped",
          kept: true,
          held: "partial",
          reason: STOPPED_BY[kind]["offline-at-start"],
        },
        stored: Option.some(OLD_MD5),
        whole: true,
        old: true,
        usage: { kept: KEPT_OLD.byteLength, notKept: 0 },
      });
    }),
);

const STOPPED_BY: Record<
  KeepSource,
  Record<Exclude<SourceFailure, "waits-until-stopped">, KeepStop>
> = {
  "zotlit-cloud": {
    "offline-at-half": "offline",
    "offline-at-start": "offline",
    refused: "plan-required",
  },
  "zotero-storage": {
    "offline-at-half": "zotero-storage-offline",
    "offline-at-start": "zotero-storage-offline",
    refused: "failed",
  },
  webdav: {
    "offline-at-half": "webdav-offline",
    "offline-at-start": "webdav-offline",
    refused: "webdav-refused",
  },
};

const keptOldWith = Effect.fnUntraced(function* (stand: Stand) {
  const t = yield* keepWith(stand);
  yield* t.store.open(KEPT_OLD_FILE, {
    attachmentKey: FIRST,
    itemKey: ITEM,
    name: "A.pdf",
  });
  yield* t.store.write(KEPT_OLD_FILE, 0, KEPT_OLD);
  return t;
});

const heldOld = (store: AttachmentStore["Service"]) =>
  Effect.gen(function* () {
    const found = yield* store.find(FIRST);
    const old = yield* store.read(KEPT_OLD_FILE, 0, KEPT_OLD.byteLength);
    return {
      stored: Option.map(found, ({ file }) => file.md5),
      whole: yield* isWhole(store, FIRST),
      old: Option.isSome(old),
      usage: yield* store.usage,
    };
  });

it.effect.each(
  KEEP_SOURCES.flatMap((kind) =>
    SOURCE_FAILURES.map((failure) => [kind, failure] as const),
  ),
)(
  "keeps the older whole file of a kept paper when the newer one from %s fails as %s, and reports why",
  ([kind, failure]) =>
    Effect.gen(function* () {
      const log: string[] = [];
      using logs = captureLogRecords("info");
      const t = yield* keptOldWith({
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, kind]]),
        sources: [scriptedSource(kind, fileOf(FIRST), { failure, log })],
      });
      t.library.files.set(FIRST, {
        md5: FILES[FIRST]!.md5,
        mtime: 1_700_000_000_000,
        size: null,
      });
      const keep = someKeep(t.keep);
      if (failure === "waits-until-stopped") {
        yield* keep.send(ITEM, "keep");
        yield* until(() => expect(log).toContain("waiting"));
        yield* keep.send(ITEM, "stop");
        yield* settled(keep);
      } else yield* keepToEnd(t);
      expect({
        status: yield* keep.watch(ITEM),
        ...(yield* heldOld(t.store)),
        stages: logs.records
          .filter(({ rawMessage }) => rawMessage.startsWith("A keep "))
          .flatMap(({ properties }) =>
            [properties["path"], properties["reason"]].filter(
              (value) => value !== undefined,
            ),
          ),
      }).toEqual({
        status:
          failure === "waits-until-stopped"
            ? { kind: "cloud", held: "partial" }
            : {
                kind: "stopped",
                kept: true,
                held: "partial",
                reason: STOPPED_BY[kind][failure],
              },
        stored: Option.some(OLD_MD5),
        whole: true,
        old: true,
        usage:
          failure === "waits-until-stopped"
            ? { kept: 0, notKept: KEPT_OLD.byteLength }
            : { kept: KEPT_OLD.byteLength, notKept: 0 },
        stages: ["locate"],
      });
    }),
);

it.effect(
  "keeps the older whole file of a kept paper when the user's WebDAV server goes offline in the middle of the newer one",
  () =>
    Effect.gen(function* () {
      const dav = davWith({ offlineFrom: 4 });
      const t = yield* keptOldWith({
        sources: [davSource(dav)],
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, "webdav"]]),
      });
      t.library.files.set(FIRST, {
        md5: DAV_MD5,
        mtime: 1_700_000_000_000,
        size: null,
      });
      yield* keepToEnd(t);
      expect(dav.requests.length).toBeGreaterThan(0);
      expect({
        status: yield* someKeep(t.keep).watch(ITEM),
        ...(yield* heldOld(t.store)),
      }).toEqual({
        status: {
          kind: "stopped",
          kept: true,
          held: "partial",
          reason: "webdav-offline",
        },
        stored: Option.some(OLD_MD5),
        whole: true,
        old: true,
        usage: { kept: KEPT_OLD.byteLength, notKept: 0 },
      });
    }),
);

it.effect(
  "fills a kept file again with the newer version at the next sync of the online library, and keeps it with no request after Keep is turned off and on",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      const oldHeld = Effect.map(t.store.read(KEPT_OLD_FILE, 0, 8), (bytes) =>
        Option.isSome(bytes),
      );
      yield* t.store.open(KEPT_OLD_FILE, {
        attachmentKey: FIRST,
        itemKey: ITEM,
        name: "A.pdf",
      });
      yield* t.store.write(KEPT_OLD_FILE, 0, KEPT_OLD);
      t.library.files.set(FIRST, {
        md5: OLD_MD5,
        mtime: 1_700_000_000_000,
        size: null,
      });
      yield* keepToEnd(t);
      const before = {
        locates: t.account.locates.length,
        ranges: r2.asked.length,
      };

      t.library.files.set(FIRST, {
        md5: FILES[FIRST]!.md5,
        mtime: 1_700_000_000_001,
        size: null,
      });
      yield* PubSub.publish(t.events, { _tag: "changed" });
      yield* fireTriggers;
      yield* until(() => expect(t.account.locates).toEqual([FIRST]));
      yield* settled(keep);
      const found = yield* t.store.find(FIRST);
      const synced = {
        status: yield* keep.watch(ITEM),
        md5: Option.map(found, ({ file }) => file.md5),
        old: yield* oldHeld,
      };
      yield* keep.send(ITEM, "unkeep");
      const asked = r2.asked.length;
      yield* keepToEnd(t);

      expect({
        before,
        synced,
        again: yield* keep.watch(ITEM),
        requests: [t.account.locates.length, r2.asked.length - asked],
      }).toEqual({
        before: { locates: 0, ranges: 0 },
        synced: {
          status: KEPT,
          md5: Option.some(FILES[FIRST]!.md5),
          old: false,
        },
        again: KEPT,
        requests: [1, 0],
      });
    }),
);

it.effect.each(["download", "keep"] as const)(
  "refuses the stale locator and closes both previews on %s",
  (command) =>
    Effect.gen(function* () {
      const t = yield* keptOldWith({
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, "zotlit-cloud"]]),
        sources: [
          scriptedSource(
            "zotlit-cloud",
            { ...fileOf(FIRST), md5: OLD_MD5, bytes: KEPT_OLD },
            { failure: null, log: [] },
          ),
        ],
      });
      t.library.files.set(FIRST, {
        md5: FILES[FIRST]!.md5,
        mtime: 1_700_000_000_000,
        size: null,
      });
      let closed = 0;
      watchFile(t.store, KEPT_OLD_FILE)(() => closed++);
      watchFile(t.store, KEPT_OLD_FILE)(() => closed++);
      yield* keepToEnd(t, ITEM, command);
      const status = yield* someKeep(t.keep).watch(ITEM);
      expect(status).toMatchObject({ kind: "stopped", reason: "file-changed" });
      expect(closed).toBe(2);
    }),
);

it.effect.each(KEEP_SOURCES)(
  "downloads from %s again when only the locator confirms the cached digest",
  (kind) =>
    Effect.gen(function* () {
      const log: string[] = [];
      const t = yield* keptOldWith({
        device: deviceWith([[FILE_SYNC_SOURCE_KEY, kind]]),
        sources: [
          scriptedSource(
            kind,
            { ...fileOf(FIRST), md5: OLD_MD5, bytes: KEPT_OLD },
            { failure: null, log },
          ),
        ],
      });
      t.library.files.delete(FIRST);
      yield* keepToEnd(t);
      expect(log).toContain("read");
      const status = yield* someKeep(t.keep).watch(ITEM);
      expect(status).toEqual({ kind: "cloud", held: "partial", kept: true });
    }),
);
