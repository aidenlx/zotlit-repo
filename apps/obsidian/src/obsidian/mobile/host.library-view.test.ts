// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import type { App, Workspace as ObsidianWorkspace } from "obsidian";
import { afterEach, vi } from "vitest";

import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { ItemActions } from "@zotlit/library-view/obsidian/library/item-actions.ts";
import { openItemPdf } from "@zotlit/library-view/obsidian/library/item-actions.ts";
import { rowMenu } from "@zotlit/library-view/obsidian/library/row-menu.ts";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import {
  Workspace,
  workspaceTrigger,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { featureServices } from "@zotlit/plugin-shell/obsidian/compose.ts";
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
  statusWhen,
} from "./__fixtures__/keep-stand.ts";
import { mobileFeatures } from "./features.ts";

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
