// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, PubSub, Queue, Stream } from "effect";
import type { App, Workspace as ObsidianWorkspace } from "obsidian";
import { afterEach, vi } from "vitest";

import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { LibraryViewHost } from "@zotlit/library-view/obsidian/library/host-port.ts";
import type { ItemActions } from "@zotlit/library-view/obsidian/library/item-actions.ts";
import { openItemPdf } from "@zotlit/library-view/obsidian/library/item-actions.ts";
import { rowMenu } from "@zotlit/library-view/obsidian/library/row-menu.ts";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import {
  Workspace,
  workspaceTrigger,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { storedPresence } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import {
  directPreview,
  wholePreview,
  storeBackedSource,
  watchFile,
} from "@zotlit/plugin-services/core/attachment-file/stored-source.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { entryName } from "@zotlit/plugin-services/worker/attachment-file/layout.ts";
import {
  presenceOf,
  StoreFailed,
} from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import {
  SourceReadFailed,
  locateFile,
} from "@zotlit/plugin-services/worker/attachment-file/verification.ts";
import { featureServices } from "@zotlit/plugin-shell/obsidian/compose.ts";
import type { OnDeviceFiles } from "@zotlit/query-views/core/query-view/on-device.ts";
import {
  inProcessReadsService,
  memoryOpener,
  seedWorksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { serveR2 } from "./__fixtures__/file-sources.ts";
import { mobileHostBase } from "./__fixtures__/host-base.ts";
import {
  ITEM,
  FIRST,
  currentFile,
  LATER,
  fileOf,
  pdf,
  keepToEnd,
  keepWith,
  noticesShown,
  someKeep,
  stateWhen,
} from "./__fixtures__/keep-stand.ts";
import { mobileFeatures } from "./features.ts";
import { KEPT_ICON } from "./item-files.ts";
import { KeepOnDevice } from "./keep-on-device.ts";
import { MobileOpens } from "./open-attachment.ts";
import { makeOpens } from "./open-progress.ts";
import { mobileStandIns } from "./stand-ins.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const ONE_PDF = "SNGL2345";
const TWO_PDFS = "MANY2345";

const libraryReads = () =>
  inProcessReadsService(
    memoryOpener(() =>
      seedWorksSql(
        [
          { itemID: 1, key: ONE_PDF },
          { itemID: 2, key: TWO_PDFS },
        ],
        [
          { key: "SNAP2345", path: "storage:page.html", parentItemID: 1 },
          { key: "PDFA2345", path: "storage:one.pdf", parentItemID: 1 },
          { key: "PDFB2345", path: "storage:first.pdf", parentItemID: 2 },
          { key: "PDFC2345", path: "storage:second.pdf", parentItemID: 2 },
        ].map((attachment, index) => ({
          ...attachment,
          itemID: 20 + index,
          linkMode: 0,
        })),
      ),
    ).open,
  );

const openPdfOnMobile = (indexedKey: string) => {
  const notifier = testNotifier();
  return Effect.gen(function* () {
    const reads = yield* Effect.acquireDisposable(Effect.sync(libraryReads));
    const context = yield* Layer.build(
      featureServices(mobileFeatures, mobileHostBase(mobileFeatures, notifier)),
    );
    const opener = Context.get(context, TargetOpener);
    const asked: OpenTarget[] = [];
    yield* openItemPdf(
      {
        app: stubService<App>("App", {}),
        registry: stubService<ViewRegistryHandle>("ViewRegistryHandle", {}),
        opens: Option.none(),
        opener: {
          ...opener,
          open: (target, pane) => {
            asked.push(target);
            return opener.open(target, pane);
          },
        },
      },
      indexedKey,
      false,
    ).pipe(
      Effect.provide(
        Layer.mock(ZoteroReads, {
          reads: reads.reads,
          snapshot: Effect.succeed(reads.reads),
        }),
      ),
      Effect.provide(context),
    );
    return {
      asked,
      notices: notifier.notices.map(({ messages: [message] }) => {
        const { title, lines } = noticeContentOf(message);
        return { title, lines: lines ?? [] };
      }),
    };
  }).pipe(Effect.scoped);
};

const SIGNED_OUT_NOTICE = {
  title: m.notice_open_mobile_signed_out(),
  lines: [m.notice_open_mobile_use_zotero_storage()],
};

it.effect(
  "opens the PDF of a paper of the Library View through the Mobile Open, which asks a signed-out user to sign in to ZotLit Cloud for a file not on the device",
  () =>
    Effect.gen(function* () {
      const opened = yield* openPdfOnMobile(ONE_PDF);
      expect(opened).toEqual({
        asked: [{ kind: "attachment", attachmentKey: "PDFA2345" }],
        notices: [SIGNED_OUT_NOTICE],
      });
    }),
);

it.effect(
  "opens the first PDF of a paper with several PDFs through the Mobile Open, with no picker",
  () =>
    Effect.gen(function* () {
      const opened = yield* openPdfOnMobile(TWO_PDFS);
      expect(opened).toEqual({
        asked: [{ kind: "attachment", attachmentKey: "PDFB2345" }],
        notices: [SIGNED_OUT_NOTICE],
      });
    }),
);

const itemMenuOn = (
  workspace: Pick<ObsidianWorkspace, "trigger">,
  indexedKey: string,
) => {
  rowMenu(
    {
      actions: stubService<ItemActions>("ItemActions", {}),
      literatureNotes: { canCreate: false, find: () => null },
      workspace,
    },
    { indexedKey, pdf: true },
  );
  return Menu.instances.at(-1)!;
};

const keepRowOf = (menu: Menu) =>
  menu.items.find(({ title }) => title === m.keep_menu_keep());

it.effect(
  "offers Keep on this device in the row menu of the Library View on the Mobile host",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        featureServices(mobileFeatures, mobileHostBase(mobileFeatures)),
      );
      const menu = itemMenuOn(
        workspaceTrigger(Context.get(context, Workspace), Effect.runSync),
        ITEM,
      );
      expect(keepRowOf(menu)).toMatchObject({
        icon: "circle-check",
        checked: false,
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "checks Keep on this device in the row menu of a kept paper, and a tap on it stops keeping the paper and leaves its file on the device",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith({ current: [FIRST] });
      const keep = someKeep(t.keep);
      yield* keepToEnd(t);
      const row = keepRowOf(itemMenuOn(t.workspace, ITEM));
      const checked = row?.checked;
      row?.click();
      yield* stateWhen(keep, (state) => state.kind !== "kept");

      expect({ checked, state: yield* keep.watch(ITEM) }).toEqual({
        checked: true,
        state: { kind: "downloaded" },
      });
    }),
);

const libraryViewHostLayer = () => {
  const group = mobileStandIns.find(({ provides }) =>
    provides.includes(LibraryViewHost),
  );
  if (!group) throw new Error("No stand-in gives LibraryViewHost");
  return group.layer as Layer.Layer<
    LibraryViewHost,
    never,
    KeepOnDevice | LibrarySource | MobileOpens | Notifier
  >;
};

const hostOn = (
  keep: KeepOnDevice["Service"],
  opens: MobileOpens["Service"] = MobileOpens.of({
    opens: makeOpens(() => 0),
    openItem: () => {},
    stop: () => {},
  }),
) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      libraryViewHostLayer().pipe(
        Layer.provide([
          Layer.succeed(KeepOnDevice, keep),
          Layer.succeed(MobileOpens, opens),
          Layer.succeed(
            LibrarySource,
            stubService<LibrarySource["Service"]>("LibrarySource", {
              active: "web-api",
              viewChanges: Stream.never,
              stopSync: Effect.void,
            }),
          ),
          testNotifier().layer,
        ]),
      ),
    );
    return Context.get(context, LibraryViewHost);
  });

const filesOn = (keep: KeepOnDevice["Service"]) =>
  Effect.map(hostOn(keep), ({ onDevice }) =>
    Option.getOrThrowWith(
      onDevice,
      () => new Error("The Library View got no files on the device"),
    ),
  );

const lookOf = (files: OnDeviceFiles, itemKey: string) => files.get(itemKey);

it.effect(
  "marks a paper of the Library View on a phone as downloading, stopped, downloaded or kept",
  () =>
    Effect.gen(function* () {
      const { r2, reopen } = serveR2(fileOf);
      const t = yield* keepWith({ current: [FIRST] });
      const keep = someKeep(t.keep);
      const files = yield* filesOn(t.keep);
      const unkept = lookOf(files, ITEM);
      r2.holdFrom = 2;
      yield* keep.send(ITEM, "keep");
      yield* r2.requested(4);
      const downloading = lookOf(files, ITEM);
      r2.offline = true;
      r2.release();
      yield* noticesShown(t, 2);
      const stopped = lookOf(files, ITEM);
      r2.offline = false;
      reopen();
      r2.holdFrom = Number.POSITIVE_INFINITY;
      yield* keepToEnd(t, ITEM, "download");
      const kept = lookOf(files, ITEM);
      yield* keep.send(ITEM, "unkeep");
      yield* stateWhen(keep, (state) => state.kind === "downloaded");

      expect({
        unkept,
        downloading,
        stopped,
        kept,
        downloaded: lookOf(files, ITEM),
      }).toEqual({
        unkept: null,
        downloading: {
          kind: "downloading",
          icon: "arrow-down-to-line",
          label: m.keep_mark_downloading({ percent: 40 }),
          progress: null,
          stopReason: null,
        },
        stopped: {
          kind: "stopped",
          icon: "circle-alert",
          label: m.keep_mark_stopped(),
          progress: null,
          stopReason: m.keep_stop_offline(),
        },
        kept: {
          kind: "kept",
          icon: KEPT_ICON,
          label: m.keep_mark_kept(),
          progress: null,
          stopReason: null,
        },
        downloaded: {
          kind: "downloaded",
          icon: "circle-check",
          label: m.keep_mark_downloaded(),
          progress: null,
          stopReason: null,
        },
      });
    }),
);

const failures = ["size", "digest", "md5", "range-end", "unreadable"] as const;
const sources = ["ranged preview", "whole preview", "locator"] as const;

it.effect.each(
  sources.flatMap((source) =>
    failures.map((failure) => [source, failure] as const),
  ),
)(
  "withdraws a positive mark and two open views on a %s failure (%s)",
  ([path, fault]) =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const scans = yield* Queue.unbounded<void>();
      let observe = false;
      const t = yield* keepWith({
        current: [FIRST],
        store: (store) => ({
          ...store,
          holdings: store.holdings.pipe(
            Effect.tap(() =>
              observe ? Queue.offer(scans, undefined) : Effect.void,
            ),
          ),
        }),
      });
      const keep = someKeep(t.keep);
      const files = yield* filesOn(t.keep);
      yield* keepToEnd(t, ITEM, "download");
      const leave = files.subscribe(ITEM, () => {});
      expect(files.get(ITEM)?.kind).toBe("downloaded");
      const found = yield* t.store.find(FIRST);
      const { file } = Option.getOrThrow(found);
      const failure = Effect.fail(
        SourceReadFailed.make({
          reason: "failed",
          message: "Source read failed",
          ...(fault === "unreadable" ? {} : { mismatch: fault }),
        }),
      );
      let closed = 0;
      watchFile(t.store, file)(() => closed++);
      watchFile(t.store, file)(() => closed++);
      const checks: unknown[] = [];
      t.store.invalidations.add((_, check) => checks.push(check));
      observe = true;
      switch (path) {
        case "locator":
          yield* Effect.flip(
            locateFile(t.store, failure, Effect.succeed(file)),
          );
          break;
        case "whole preview": {
          const source = wholePreview(t.store, {
            ...file,
            kind: "whole",
            download: () => failure,
          });
          yield* Effect.flip(source.read);
          break;
        }
        case "ranged preview": {
          const source = directPreview(t.store, {
            ...file,
            kind: "ranged",
            read: () => failure,
          });
          yield* Effect.flip(source.read(0, 8));
          break;
        }
      }
      yield* Queue.take(scans);
      yield* Effect.yieldNow;
      const status = yield* keep.watch(ITEM);
      expect(status.kind).toBe("cloud");
      expect(checks).toEqual([
        fault === "unreadable"
          ? { _tag: "Unknown" }
          : { _tag: "Rejected", reason: fault },
      ]);
      expect(closed).toBe(2);
      expect(files.get(ITEM)).toBeNull();
      const menu = itemMenuOn(t.workspace, ITEM);
      expect(
        menu.items.some((item) => item.title === m.keep_menu_download()),
      ).toBe(true);
      leave();
    }),
);

it.effect.each(["missing", "torn", "locked", "data locked"] as const)(
  "withdraws the offline mark and both previews after a %s header or data read",
  (fault) =>
    Effect.gen(function* () {
      serveR2(fileOf);
      for (const command of ["keep", "download"] as const) {
        const t = yield* keepWith({ current: [FIRST] });
        const keep = someKeep(t.keep);
        const files = yield* filesOn(t.keep);
        yield* keepToEnd(t, ITEM, command);
        const leave = files.subscribe(ITEM, () => {});
        expect(files.get(ITEM)?.kind).toBe(
          command === "keep" ? "kept" : "downloaded",
        );
        const found = yield* t.store.find(FIRST);
        const { file } = Option.getOrThrow(found);
        let closed = 0;
        watchFile(t.store, file)(() => closed++);
        watchFile(t.store, file)(() => closed++);
        const name = entryName({
          kind: fault === "data locked" ? "data" : "head",
          md5: file.md5,
        });
        let unlock = () => {};
        if (fault === "missing") yield* t.folder.remove(name);
        else if (fault === "torn") t.folder.tear(name, 1);
        else {
          const opened = yield* t.folder.open(name, "existing");
          const lock = Option.getOrThrow(opened);
          unlock = () => lock.close();
        }
        if (fault !== "data locked") {
          yield* Effect.result(t.store.find(FIRST));
          expect(closed).toBe(2);
        }
        const held = yield* t.store.holdings;
        expect(held).toEqual([]);
        expect(closed).toBe(2);
        yield* PubSub.publish(t.events, { _tag: "changed" });
        yield* stateWhen(
          keep,
          (state) => state.kind === "cloud" && state.held === "none",
        );
        expect(files.get(ITEM)).toBeNull();
        const menu = itemMenuOn(t.workspace, ITEM);
        expect(
          menu.items.some((item) => item.title === m.keep_menu_download()),
        ).toBe(true);
        expect(keepRowOf(menu)?.checked).toBe(command === "keep");
        unlock();
        leave();
      }
    }),
);

it.effect.each([
  "verified",
  "missing",
  "wrong size",
  "wrong digest",
  "wrong range end",
  "new library MD5",
  "failed inventory",
  "failed inventory after rejection",
] as const)("derives presence, previews, marks and menus after %s", (result) =>
  Effect.gen(function* () {
    serveR2(fileOf);
    for (const command of ["download", "keep"] as const) {
      let refused = false;
      const failed = yield* Queue.unbounded<void>();
      const t = yield* keepWith({
        current: [FIRST],
        store: (store) => ({
          ...store,
          holdings: Effect.suspend(() =>
            refused
              ? Effect.andThen(
                  Queue.offer(failed, undefined),
                  Effect.fail(
                    StoreFailed.make({ message: "Inventory locked" }),
                  ),
                )
              : store.holdings,
          ),
        }),
      });
      const keep = someKeep(t.keep);
      const files = yield* filesOn(t.keep);
      yield* keepToEnd(t, ITEM, command);
      const mark = command === "keep" ? "kept" : "downloaded";
      const leave = files.subscribe(ITEM, () => {});
      expect(files.get(ITEM)?.kind).toBe(mark);
      const found = yield* t.store.find(FIRST);
      const { file, owner } = Option.getOrThrow(found);
      const closed: string[] = [];
      watchFile(t.store, file)(() => closed.push("first"));
      watchFile(t.store, file)(() => closed.push("second"));
      const name = entryName({ kind: "data", md5: file.md5 });
      switch (result) {
        case "verified":
          break;
        case "missing":
          yield* t.folder.remove(name);
          break;
        case "failed inventory":
          refused = true;
          yield* PubSub.publish(t.events, { _tag: "changed" });
          break;
        case "new library MD5":
          t.library.files.set(FIRST, currentFile(LATER));
          yield* PubSub.publish(t.events, { _tag: "changed" });
          yield* stateWhen(keep, (state) => state.kind === "cloud");
          break;
        case "wrong range end": {
          const source = yield* storeBackedSource({
            store: t.store,
            file,
            presence: presenceOf([]),
            network: Effect.succeed({
              ...file,
              kind: "ranged",
              read: () => Effect.succeed(new Uint8Array(7)),
            }),
          });
          const error = yield* Effect.flip(source.read(0, 8));
          expect(error.rejection).toEqual({
            _tag: "Rejected",
            reason: "range-end",
          });
          break;
        }
        default: {
          const opened = yield* t.folder.open(name, "existing");
          const data = Option.getOrThrow(opened);
          if (result === "wrong size") data.truncate(file.size - 1);
          else data.write(Uint8Array.of(177), { at: 0 });
          data.flush();
          data.close();
          refused = result === "failed inventory after rejection";
        }
      }
      const presence = yield* storedPresence(t.store, file, owner);
      if (refused) {
        yield* Queue.take(failed);
        yield* stateWhen(
          keep,
          (state) => state.kind === "cloud" && state.held === "none",
        );
      }
      const menu = itemMenuOn(t.workspace, ITEM);
      const holdings = yield* t.store.holdings;
      const current = result === "verified";
      const intact =
        current ||
        result === "new library MD5" ||
        result === "failed inventory";
      expect({
        present: presence.length > 0,
        whole: holdings.some((row) => row.check._tag === "Verified"),
        closed,
        mark: files.get(ITEM)?.kind,
        download: menu.items.some(
          (item) => item.title === m.keep_menu_download(),
        ),
        checked: keepRowOf(menu)?.checked,
        selected: yield* t.store.keptItems,
      }).toEqual({
        present: intact,
        whole: intact,
        closed: current ? [] : ["first", "second"],
        mark: current ? mark : undefined,
        download: !current,
        checked: command === "keep",
        selected: command === "keep" ? [ITEM] : [],
      });
      if (!intact && command === "keep") {
        refused = false;
        yield* keepToEnd(t, ITEM, "download");
        expect(files.get(ITEM)?.kind).toBe("kept");
      }
      leave();
    }
  }),
);

const OTHER = "SCND2345";
const OTHER_ID = 8;

it.effect(
  "wakes only the row of the paper whose file changed on the device, and keeps the state of the other",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith({ current: [FIRST, LATER] });
      t.library.items.set(OTHER, OTHER_ID);
      t.library.attachments.set(OTHER_ID, [pdf(LATER)]);
      yield* keepToEnd(t, OTHER);
      const files = yield* filesOn(t.keep);
      const woken = yield* Queue.unbounded<void>();
      const wakes = new Map([
        [ITEM, 0],
        [OTHER, 0],
      ]);
      for (const itemKey of [ITEM, OTHER])
        files.subscribe(itemKey, () => {
          wakes.set(itemKey, (wakes.get(itemKey) ?? 0) + 1);
          if (itemKey === ITEM) Queue.offerUnsafe(woken, undefined);
        });
      const other = files.get(OTHER);
      yield* keepToEnd(t);
      while (files.get(ITEM)?.kind !== "kept") yield* Queue.take(woken);

      expect({
        woken: (wakes.get(ITEM) ?? 0) > 0,
        otherWakes: wakes.get(OTHER),
        other: files.get(OTHER)?.kind,
        sameOther: files.get(OTHER) === other,
      }).toEqual({
        woken: true,
        otherWakes: 0,
        other: "kept",
        sameOther: true,
      });
    }),
);

it.effect(
  "marks a paper whose PDF opens at once with the open's progress, in the slot of the kept mark, and wakes only that paper's row",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      t.library.items.set(OTHER, OTHER_ID);
      const opens = makeOpens(() => 0);
      const host = yield* hostOn(
        t.keep,
        MobileOpens.of({
          opens,
          openItem: (itemKey) => {
            opens.begin({ itemKey, attachmentKey: null }, "item");
          },
          stop: () => {},
        }),
      );
      const files = Option.getOrThrow(host.onDevice);
      const wakes = new Map([
        [ITEM, 0],
        [OTHER, 0],
      ]);
      for (const itemKey of [ITEM, OTHER])
        files.subscribe(itemKey, () =>
          wakes.set(itemKey, (wakes.get(itemKey) ?? 0) + 1),
        );
      const before = lookOf(files, ITEM);
      Option.getOrThrow(host.opens).openOrJoin(ITEM, false);
      const tapped = lookOf(files, ITEM);
      const entry = opens.ofItem(ITEM)!;
      opens.step(entry, {
        kind: "bytes",
        from: "zotero-storage",
        added: 1_200_000,
        total: 10_000_000,
      });
      const fetching = lookOf(files, ITEM);
      opens.step(entry, { kind: "drawn" });

      expect({
        before,
        tapped,
        fetching,
        after: lookOf(files, ITEM),
        wakes: Object.fromEntries(wakes),
      }).toEqual({
        before: null,
        tapped: {
          kind: "opening",
          icon: "arrow-down-to-line",
          label: m.open_mark_opening(),
          progress: null,
          stopReason: null,
        },
        fetching: {
          kind: "opening",
          icon: "arrow-down-to-line",
          label: m.open_mark_opening_progress({ progress: "12%" }),
          progress: "12%",
          stopReason: null,
        },
        after: null,
        wakes: { [ITEM]: 3, [OTHER]: 0 },
      });
    }),
);

it.effect.each(["download", "keep"] as const)(
  "withdraws the mark and refuses reuse on %s when only the declared size changes",
  (command) =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith({ current: [FIRST] });
      const files = yield* filesOn(t.keep);
      yield* keepToEnd(t, ITEM, "download");
      const leave = files.subscribe(ITEM, () => {});
      expect(files.get(ITEM)?.kind).toBe("downloaded");
      const found = yield* t.store.find(FIRST);
      const { file } = Option.getOrThrow(found);
      const next = { ...currentFile(FIRST), size: file.size + 1 };
      const closed: string[] = [];
      watchFile(t.store, file)(() => closed.push("first"));
      watchFile(t.store, file)(() => closed.push("second"));
      watchFile(t.store, next)(() => closed.push("replacement"));
      t.library.files.set(FIRST, next);
      yield* keepToEnd(t, ITEM, command);
      const status = yield* someKeep(t.keep).watch(ITEM);
      expect(status).toMatchObject({
        kind: "stopped",
        reason: "file-changed",
      });
      expect(closed).toEqual(["first", "second"]);
      expect(files.get(ITEM)?.kind).not.toBe("downloaded");
      expect(
        itemMenuOn(t.workspace, ITEM).items.some(
          (item) => item.title === m.keep_menu_download(),
        ),
      ).toBe(true);
      leave();
    }),
);

it.effect(
  "keeps both fresh previews through a transient failure and retry",
  () =>
    Effect.gen(function* () {
      const t = yield* keepWith({ current: [FIRST] });
      const { md5, bytes } = fileOf(FIRST);
      let calls = 0;
      const source = directPreview(t.store, {
        md5,
        size: bytes.length,
        kind: "ranged",
        read: () =>
          ++calls === 1
            ? Effect.fail(
                SourceReadFailed.make({ reason: "failed", message: "503" }),
              )
            : Effect.succeed(bytes.slice(0, 8)),
      });
      let closed = 0;
      source.onInvalidated(() => closed++);
      source.onInvalidated(() => closed++);
      yield* Effect.flip(source.read(0, 8));
      const retried = yield* source.read(0, 8);
      expect(retried).toEqual(bytes.slice(0, 8));
      expect(closed).toBe(0);
    }),
);
