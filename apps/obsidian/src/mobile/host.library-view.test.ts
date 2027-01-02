import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Stream } from "effect";
import type { App, Workspace as ObsidianWorkspace } from "obsidian";
import { afterEach, beforeEach, vi } from "vitest";

import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { LibraryViewHost } from "@zotlit/library-view/obsidian/library/host-port.ts";
import type { ItemActions } from "@zotlit/library-view/obsidian/library/item-actions.ts";
import { openItemPdf } from "@zotlit/library-view/obsidian/library/item-actions.ts";
import { rowMenu } from "@zotlit/library-view/obsidian/library/row-menu.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { featureServices } from "@zotlit/plugin-shell/obsidian/compose.ts";
import type { OnDeviceFiles } from "@zotlit/query-views/core/query-view/on-device.ts";
import type { PaperMenuItem } from "@zotlit/query-views/obsidian/search-view/paper-menu.ts";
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
  fileOf,
  keepToEnd,
  keepWith,
  someKeep,
  stateWhen,
} from "./__fixtures__/keep-stand.ts";
import { mobileFeatures } from "./features.ts";
import { CLOUD, itemLook } from "./item-files.ts";
import { KeepOnDevice } from "./keep-on-device.ts";
import { MobileOpens } from "./open-attachment.ts";
import { makeOpens } from "./open-progress.ts";
import { mobileStandIns } from "./stand-ins.ts";

import { stubBrowserWindow } from "#__fixtures__/browser-window.ts";

beforeEach(() => {
  stubBrowserWindow();
});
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
      notices: notifier.notices.length,
    };
  }).pipe(Effect.scoped);
};

it.effect(
  "opens the PDF of a paper of the Library View through the Mobile Open, which asks a signed-out user to sign in to ZotLit Cloud for a file not on the device",
  () =>
    Effect.gen(function* () {
      const opened = yield* openPdfOnMobile(ONE_PDF);
      expect(opened).toEqual({
        asked: [{ kind: "attachment", attachmentKey: "PDFA2345" }],
        notices: 1,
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
        notices: 1,
      });
    }),
);

const itemMenuOn = (
  workspace: Pick<ObsidianWorkspace, "trigger">,
  indexedKey: string,
  hit?: PaperMenuItem["hit"],
) => {
  rowMenu(
    {
      actions: stubService<ItemActions>("ItemActions", {}),
      literatureNotes: { find: () => null },
      workspace,
    },
    { indexedKey, pdf: true, isStandalone: false, hit },
  );
  return Menu.instances.at(-1)!;
};

const keepRowOf = (menu: Menu) =>
  menu.items.find(({ checked }) => checked !== null);

it.effect(
  "checks Keep on this device in the row menu of a kept paper, and a tap on it stops keeping the paper and leaves its file on the device",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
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

it.effect(
  "offers Keep on this device and Download full PDF for a match in a PDF that the device can get, and neither for one whose file is only on a computer",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const fileCommandsOf = (isWithoutFile: boolean) => {
        const titles = itemMenuOn(t.workspace, ITEM, {
          open: () => {},
          link: null,
          isWithoutFile,
        }).items.map(({ title }) => title);
        return itemLook(CLOUD).menu.flatMap(({ title, command }) =>
          titles.includes(title) ? [command] : [],
        );
      };
      expect([fileCommandsOf(false), fileCommandsOf(true)]).toEqual([
        ["download", "keep"],
        [],
      ]);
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

const lookOf = (files: OnDeviceFiles, itemKey: string) => {
  const look = files.get(itemKey);
  if (look === null) return null;
  const { label: _label, ...rest } = look;
  return rest;
};

const OTHER = "SCND2345";
const OTHER_ID = 8;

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
          progress: null,
          stopReason: null,
        },
        fetching: {
          kind: "opening",
          icon: "arrow-down-to-line",
          progress: "12%",
          stopReason: null,
        },
        after: null,
        wakes: { [ITEM]: 3, [OTHER]: 0 },
      });
    }),
);
