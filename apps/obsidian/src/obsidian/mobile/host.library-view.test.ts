// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Queue, Stream } from "effect";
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
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { featureServices } from "@zotlit/plugin-shell/obsidian/compose.ts";
import type { OnDeviceFiles } from "@zotlit/query-views/core/query-view/on-device.ts";
import { onDeviceLook } from "@zotlit/query-views/core/query-view/on-device.ts";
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
  LATER,
  fileOf,
  pdf,
  keepToEnd,
  keepWith,
  noticesShown,
  someKeep,
  statusWhen,
} from "./__fixtures__/keep-stand.ts";
import { mobileFeatures } from "./features.ts";
import { KeepOnDevice } from "./keep-on-device.ts";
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
        icon: "arrow-down-to-line",
        checked: false,
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "checks Keep on this device in the row menu of a kept paper, and a tap on it removes the file from the device",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      yield* keepToEnd(t);
      const row = keepRowOf(itemMenuOn(t.workspace, ITEM));
      const checked = row?.checked;
      row?.click();
      yield* statusWhen(keep, (status) => !status.kept);

      expect({ checked, status: yield* keep.status(ITEM) }).toEqual({
        checked: true,
        status: { kept: false },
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
    KeepOnDevice | LibrarySource | Notifier
  >;
};

const filesOn = (keep: KeepOnDevice["Service"]) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      libraryViewHostLayer().pipe(
        Layer.provide([
          Layer.succeed(KeepOnDevice, keep),
          Layer.succeed(
            LibrarySource,
            stubService<LibrarySource["Service"]>("LibrarySource", {
              active: "web-api",
              viewChanges: Stream.never,
            }),
          ),
          testNotifier().layer,
        ]),
      ),
    );
    return Option.getOrThrowWith(
      Context.get(context, LibraryViewHost).onDevice,
      () => new Error("The Library View got no files on the device"),
    );
  });

const lookOf = (files: OnDeviceFiles, itemKey: string) => {
  const state = files.get(itemKey);
  return state && { ...state, ...onDeviceLook(state) };
};

it.effect(
  "marks a paper of the Library View on a phone as downloading, stopped or kept, from the downloads of Keep on this device",
  () =>
    Effect.gen(function* () {
      const { r2, reopen } = serveR2(fileOf);
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      const files = yield* filesOn(t.keep);
      const unkept = lookOf(files, ITEM);
      r2.holdFrom = 2;
      yield* keep.keep(ITEM);
      yield* r2.requested(4);
      const downloading = lookOf(files, ITEM);
      r2.offline = true;
      r2.release();
      yield* noticesShown(t, 2);
      const stopped = lookOf(files, ITEM);
      r2.offline = false;
      reopen();
      r2.holdFrom = Number.POSITIVE_INFINITY;
      yield* keepToEnd(t);

      expect({
        unkept,
        downloading,
        stopped,
        kept: lookOf(files, ITEM),
      }).toEqual({
        unkept: null,
        downloading: {
          kind: "fetching",
          percent: 40,
          icon: "arrow-down-to-line",
          label: m.keep_mark_downloading({ percent: 40 }),
        },
        stopped: {
          kind: "failed",
          reason: m.keep_stop_offline(),
          icon: "circle-alert",
          label: m.keep_mark_stopped(),
        },
        kept: {
          kind: "kept",
          icon: "circle-check",
          label: m.keep_mark_kept(),
        },
      });
    }),
);

const OTHER = "SCND2345";
const OTHER_ID = 8;

it.effect(
  "wakes only the row of the paper whose file changed on the device, and keeps the state of the other",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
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
        other: files.get(OTHER),
        sameOther: files.get(OTHER) === other,
      }).toEqual({
        woken: true,
        otherWakes: 0,
        other: { kind: "kept" },
        sameOther: true,
      });
    }),
);
