// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import type { Option } from "effect";
import { Effect, Layer, PubSub, Stream } from "effect";
import type { View } from "obsidian";
import { afterEach, vi } from "vitest";

import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import type { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { watchFile } from "@zotlit/plugin-services/core/attachment-file/stored-source.ts";
import type { FileMenuContext } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { serveR2, attachmentSources } from "./__fixtures__/file-sources.ts";
import {
  ITEM,
  FIRST,
  LATER,
  ITEM_ID,
  pdf,
  fileOf,
  keepWith,
  until,
  someKeep,
  stateWhen,
  keepToEnd,
  rowsOf,
} from "./__fixtures__/keep-stand.ts";
import type { KeepOnDeviceShape } from "./keep-on-device.ts";
import { KeepOnDevice, keepFileMenu } from "./keep-on-device.ts";
import { layerKeepPaneMenu } from "./keep-pane-menu.ts";
import { SOURCE_OWNER } from "./open-attachment.ts";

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
  stand: { readonly replicaFails?: boolean } = {},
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
  const open = (key: string, owner: string | null = SOURCE_OWNER) => {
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

const titlesOf = (menu: Menu) =>
  menu.items.map(({ title, checked }) => ({ title, checked }));

const paneOf = (t: { readonly workspace: MemoryWorkspace }, view: View) => {
  const pane = new Menu();
  t.workspace.trigger("leaf-menu", pane, { view });
  return titlesOf(pane);
};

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
    table: (yield* rowsOf(someKeep(t.keep))).map(({ title, checked }) => ({
      title,
      checked,
    })),
  };
});

const CLOUD_ENTRIES = [
  { title: m.keep_menu_download(), checked: null },
  { title: m.keep_menu_keep(), checked: false },
];

it.effect(
  "gives the pane menu of a PDF of ZotLit, the row menu of the Library View and the file menu of a literature note the same entries, the pane menu of another PDF none, and the toolbar no keep control",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith({ current: [FIRST] });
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
        kept: same([
          { title: m.keep_menu_remove(), checked: null },
          { title: m.keep_menu_keep(), checked: true },
        ]),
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

it.effect.each([
  "size change",
  "key replacement",
  "row removal",
  "additional PDF",
  "inventory removal",
] as const)("updates both previews and every menu after %s", (change) =>
  Effect.gen(function* () {
    serveR2(fileOf);
    let removed = false;
    let scans = 0;
    const t = yield* keepWith({
      current: [FIRST, LATER],
      store: (store) => ({
        ...store,
        holdings: store.holdings.pipe(
          Effect.map((rows) => {
            scans++;
            return removed ? [] : rows;
          }),
        ),
      }),
    });
    const tab = (yield* paneMenuWith(t)).open(FIRST);
    yield* until(() => expect(paneOf(t, tab.view)).toEqual(CLOUD_ENTRIES));
    yield* keepToEnd(t, ITEM, "download");
    const downloaded = yield* entriesIn(t, tab.view);
    for (const menu of Object.values(downloaded))
      expect(menu).not.toContainEqual(CLOUD_ENTRIES[0]);

    const { md5, bytes } = fileOf(FIRST);
    const file = { md5, size: bytes.length };
    const other = fileOf(LATER);
    const closed: string[] = [];
    watchFile(t.store, file)(() => closed.push("first"));
    watchFile(t.store, file)(() => closed.push("second"));
    watchFile(t.store, { md5: other.md5, size: other.bytes.length })(() =>
      closed.push("other"),
    );
    const before = t.library.fileReads;
    const previous = scans;
    if (change === "size change")
      t.library.files.set(FIRST, { md5, size: bytes.length + 1, mtime: 1 });
    else if (change === "inventory removal") removed = true;
    else if (change === "additional PDF")
      t.library.attachments.set(ITEM_ID, [pdf(FIRST), pdf(LATER)]);
    else {
      t.library.files.delete(FIRST);
      t.library.attachments.set(
        ITEM_ID,
        change === "row removal" ? [] : [pdf(LATER)],
      );
    }
    yield* PubSub.publish(t.events, { _tag: "changed" });
    yield* until(() => expect(scans).toBeGreaterThan(previous));
    yield* stateWhen(
      someKeep(t.keep),
      (state) =>
        (removed || change === "row removal" || t.library.fileReads > before) &&
        state.kind === "cloud",
    );
    const refreshed = yield* entriesIn(t, tab.view);
    for (const menu of Object.values(refreshed))
      expect(menu).toContainEqual(CLOUD_ENTRIES[0]);
    yield* until(() =>
      expect(closed).toEqual(
        change === "additional PDF" ? [] : ["first", "second"],
      ),
    );
  }),
);
