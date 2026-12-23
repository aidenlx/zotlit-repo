// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import type { Option } from "effect";
import { Effect, Layer, PubSub, Stream } from "effect";
import type { View } from "obsidian";
import { afterEach, vi } from "vitest";

import { ATTACHMENT_SOURCE_OWNER } from "@zotlit/annotations/obsidian/pdf-reader/attachment-source.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import type { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { FileMenuContext } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { serveR2, attachmentSources } from "./__fixtures__/file-sources.ts";
import {
  ITEM,
  FIRST,
  fileOf,
  keepWith,
  until,
  someKeep,
  keepToEnd,
  LATER,
  noticesShown,
  rowsOf,
} from "./__fixtures__/keep-stand.ts";
import type { KeepOnDeviceShape } from "./keep-on-device.ts";
import { KeepOnDevice, keepFileMenu } from "./keep-on-device.ts";
import { layerKeepPaneMenu } from "./keep-pane-menu.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type PaneExtension = Parameters<ReaderApi["addExtension"]>[0];
type SourceContext = Parameters<NonNullable<PaneExtension["attachSource"]>>[0];

const paneMenuWith = Effect.fnUntraced(function* (
  t: {
    readonly keep: Option.Option<KeepOnDeviceShape>;
    readonly events: PubSub.PubSub<ZoteroReadsEvent>;
    readonly workspace: MemoryWorkspace;
  },
  stand: {
    readonly replicaFails?: boolean;
    readonly standalone?: boolean;
  } = {},
) {
  const extensions: PaneExtension[] = [];
  const api = stubService<ReaderApi>("ReaderApi", {
    addExtension: (extension) => {
      extensions.push(extension);
      return () => {
        extensions.splice(extensions.indexOf(extension), 1);
      };
    },
  });
  const connected: ReaderConnectionState = { status: "connected", api };
  yield* Layer.build(
    layerKeepPaneMenu.pipe(
      Layer.provide([
        Layer.succeed(KeepOnDevice, KeepOnDevice.of(t.keep)),
        layerWorkspaceFrom(t.workspace),
        Layer.succeed(
          LibrarySource,
          stubService<LibrarySource["Service"]>("LibrarySource", {
            reads: stubService<LibrarySource["Service"]["reads"]>(
              "ZoteroReads",
              { AttachmentSources: attachmentSources(stand) },
            ),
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
            changes: Stream.make(connected),
          }),
        ),
      ]),
    ),
  );
  const open = (
    key: string,
    owner: string | null = ATTACHMENT_SOURCE_OWNER,
  ) => {
    const view = stubService<View>("View", {});
    const slot = createDiv();
    const context: SourceContext = {
      reader: stubService<SourceContext["reader"]>("PdfReader", {
        slot: () => slot,
      }),
      host: {
        kind: "view",
        source: { key, name: `${key}.pdf`, owner },
        view,
        restored: false,
        unloading: () => false,
      },
      subpath: null,
    };
    for (const extension of extensions) extension.attachSource?.(context);
    return { view, slot };
  };
  return { open };
});

const titlesOf = (menu: Menu) => menu.items.map(({ checked }) => ({ checked }));

const paneMenuOf = (t: { readonly workspace: MemoryWorkspace }, view: View) => {
  const pane = new Menu();
  t.workspace.trigger("leaf-menu", pane, { view });
  return pane;
};

const paneOf = (t: { readonly workspace: MemoryWorkspace }, view: View) =>
  titlesOf(paneMenuOf(t, view));

const entriesIn = Effect.fnUntraced(function* (
  t: Effect.Success<ReturnType<typeof keepWith>>,
  view: View,
) {
  const row = new Menu();
  t.workspace.trigger("zotlit:item-menu", row, {
    source: "library-view",
    indexedKey: ITEM,
  });
  const file = new Menu();
  keepFileMenu(t.keep, { runSync: Effect.runSync, runAndForget: () => {} })(
    file as never,
    stubService<FileMenuContext>("FileMenuContext", { itemKey: ITEM }),
  );
  return {
    pane: paneOf(t, view),
    row: titlesOf(row),
    file: titlesOf(file),
    table: (yield* rowsOf(someKeep(t.keep))).map(({ checked }) => ({
      checked,
    })),
  };
});

const CLOUD_ENTRIES = [{ checked: null }, { checked: false }];

it.effect(
  "gives the pane menu of a PDF of ZotLit, the row menu of the Library View and the file menu of a literature note the same entries, the pane menu of another PDF none, and the toolbar no keep control",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const c = yield* paneMenuWith(t);
      const tab = c.open(FIRST);
      const other = c.open(FIRST, "other-plugin");
      yield* until(() => expect(paneOf(t, tab.view)).toEqual(CLOUD_ENTRIES));
      const cloud = yield* entriesIn(t, tab.view);
      yield* keepToEnd(t);
      const kept = yield* entriesIn(t, tab.view);

      const same = (menu: unknown) => ({
        pane: menu,
        row: menu,
        file: menu,
        table: menu,
      });
      expect({
        cloud,
        kept,
        other: paneOf(t, other.view),
        toolbar: tab.slot.childElementCount,
      }).toEqual({
        cloud: same(CLOUD_ENTRIES),
        kept: same([{ checked: null }, { checked: true }]),
        other: [],
        toolbar: 0,
      });
    }),
);

it.effect(
  "gives the pane menu no keep entries while the replica cannot name the item, and gives them when the library changes",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const replica = { replicaFails: true };
      const tab = (yield* paneMenuWith(t, replica)).open(FIRST);
      const unnamed = paneOf(t, tab.view);
      replica.replicaFails = false;
      yield* PubSub.publish(t.events, { _tag: "changed" });
      yield* until(() => expect(paneOf(t, tab.view)).toEqual(CLOUD_ENTRIES));

      expect(unnamed).toEqual([]);
    }),
);

it.effect(
  "keeps a PDF with no parent item on the device under its own key from the pane menu of its tab",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      t.library.standalone.add(LATER);
      const tab = (yield* paneMenuWith(t, { standalone: true })).open(LATER);
      yield* until(() => expect(paneOf(t, tab.view)).toEqual(CLOUD_ENTRIES));
      paneMenuOf(t, tab.view)
        .items.find(({ checked }) => checked === false)
        ?.click();
      yield* noticesShown(t, 2);

      expect({
        pane: paneOf(t, tab.view),
        kept: yield* t.store.keptItems,
        holdings: yield* t.store.holdings,
      }).toEqual({
        pane: [{ checked: null }, { checked: true }],
        kept: [LATER],
        holdings: [{ attachmentKey: LATER, itemKey: LATER, whole: true }],
      });
    }),
);
