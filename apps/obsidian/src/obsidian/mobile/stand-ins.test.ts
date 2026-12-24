import { expect, it } from "@effect/vitest";
import type { Context } from "effect";
import { Effect, Layer, Option, Stream } from "effect";
// @vitest-environment happy-dom
import type { TFile } from "obsidian";

import { CitekeyNoteActions } from "@zotlit/citations/obsidian/citekey-editor/note-actions.ts";
import type { Item } from "@zotlit/db";
import { emptyStates } from "@zotlit/library-view/obsidian/library/empty-state.ts";
import { LibraryViewHost } from "@zotlit/library-view/obsidian/library/host-port.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { OnlineLibraryStatus } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import {
  formatSyncTime,
  viewOf,
} from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { syncActionOf } from "@zotlit/plugin-services/obsidian/library-source/sync-action.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";

import { KeepOnDevice } from "./keep-on-device.ts";
import { MobileOpens } from "./open-attachment.ts";
import { makeOpens } from "./open-progress.ts";
import { mobileStandIns } from "./stand-ins.ts";

import { layerUnreadViewServices } from "#services/__fixtures__/view-atoms.ts";

const layerOf = <I, R = Notifier>(
  tag: Context.Key<I, unknown>,
): Layer.Layer<I, never, R> => {
  const group = mobileStandIns.find(({ provides }) => provides.includes(tag));
  if (!group) throw new Error(`No stand-in provides ${tag.key}`);
  return group.layer as Layer.Layer<I>;
};

it("names each stand-in group once", () => {
  const names = mobileStandIns.map(({ name }) => name);
  expect(new Set(names).size).toBe(names.length);
});

const phoneHost = (status: OnlineLibraryStatus) =>
  Effect.service(LibraryViewHost).pipe(
    Effect.provide(
      layerOf<
        LibraryViewHost,
        LibrarySource | KeepOnDevice | MobileOpens | Notifier
      >(LibraryViewHost).pipe(
        Layer.provide([
          Layer.succeed(
            LibrarySource,
            stubService<LibrarySource["Service"]>("LibrarySource", {
              active: "web-api",
              stopSync: Effect.void,
              viewChanges: Stream.concat(
                Stream.succeed(
                  viewOf({
                    selected: "web-api",
                    status,
                    replace: null,
                    removal: false,
                  }),
                ),
                Stream.never,
              ),
            }),
          ),
          Layer.succeed(KeepOnDevice, KeepOnDevice.of(Option.none())),
          Layer.succeed(
            MobileOpens,
            MobileOpens.of({
              opens: makeOpens(() => 0),
              openItem: () => {},
              stop: () => {},
            }),
          ),
          testNotifier().layer,
        ]),
      ),
    ),
  );

const shownOn = (status: OnlineLibraryStatus) =>
  Effect.flatMap(phoneHost(status), ({ recovery }) =>
    Effect.map(Stream.runHead(emptyStates(recovery)), (shown) =>
      Option.getOrThrow(shown),
    ),
  );

it.effect(
  "gives the Library View no Welcome, no files on the device where Keep on this device is absent, and the online library as its recovery",
  () =>
    Effect.gen(function* () {
      const { welcome, recovery, onDevice } = yield* phoneHost({
        kind: "no-key",
      });
      expect(Option.isNone(welcome)).toBe(true);
      expect(Option.isNone(onDevice)).toBe(true);
      expect(recovery.kind).toBe("online-library");
    }),
);

it.effect(
  "asks for the Zotero API key where none is set, with the action that opens the key",
  () =>
    Effect.gen(function* () {
      const shown = yield* shownOn({ kind: "no-key" });
      expect({ action: shown.action?.kind, more: shown.more }).toEqual({
        action: "open-key",
        more: [],
      });
    }),
);

it.effect(
  "shows a key that Zotero refuses before the first sync, with the action that opens the key",
  () =>
    Effect.gen(function* () {
      const shown = yield* shownOn({
        kind: "running",
        sync: {
          state: "ready",
          syncing: false,
          syncId: null,
          waitingForReaders: false,
          problem: { _tag: "key-invalid", message: "Forbidden" },
          progress: null,
          zoteroLocale: "en-US",
          unconsentedUserID: null,
          libraries: [],
          groupVersions: {},
        },
        account: null,
        serverSchemaVersion: null,
      });
      expect({ action: shown.action?.kind, more: shown.more }).toEqual({
        action: "open-key",
        more: [],
      });
    }),
);

it.effect(
  "gives the Library View a sync action that follows the online library and syncs it",
  () => {
    const notifier = testNotifier();
    const view = viewOf({
      selected: "web-api",
      status: { kind: "no-key" },
      replace: null,
      removal: false,
    });
    let syncs = 0;
    const source = stubService<LibrarySource["Service"]>("LibrarySource", {
      active: "web-api",
      view: Effect.succeed(view),
      viewChanges: Stream.concat(Stream.succeed(view), Stream.never),
      syncNow: Effect.sync(() => {
        syncs += 1;
      }),
      stopSync: Effect.void,
    });
    return Effect.gen(function* () {
      const { sync } = yield* LibraryViewHost;
      const { changes, run } = Option.getOrThrowWith(
        sync,
        () => new Error("The Library View got no sync action"),
      );
      const [first] = yield* Stream.runCollect(Stream.take(changes, 1));
      expect(first).toEqual(syncActionOf(view, formatSyncTime));
      yield* run;
      expect(syncs).toBe(1);
    }).pipe(
      Effect.provide(
        layerOf<
          LibraryViewHost,
          LibrarySource | KeepOnDevice | MobileOpens | Notifier
        >(LibraryViewHost).pipe(
          Layer.provide([
            Layer.succeed(LibrarySource, source),
            Layer.succeed(KeepOnDevice, KeepOnDevice.of(Option.none())),
            Layer.succeed(
              MobileOpens,
              MobileOpens.of({
                opens: makeOpens(() => 0),
                openItem: () => {},
                stop: () => {},
              }),
            ),
            notifier.layer,
          ]),
        ),
      ),
    );
  },
);

it.effect(
  "opens an existing note and tells the user that creation needs the desktop app",
  () => {
    const notifier = testNotifier();
    return Effect.gen(function* () {
      const actions = yield* CitekeyNoteActions;
      const note = stubService<TFile>("TFile", { path: "Note.md" });
      expect(actions.pickExisting([note])).toBe(note);
      const createResult = yield* actions.create(stubService<Item>("Item", {}));
      expect(createResult).toBeNull();
      expect(notifier.notices).toHaveLength(1);
    }).pipe(
      Effect.provide(
        layerOf(CitekeyNoteActions).pipe(Layer.provide(notifier.layer)),
      ),
    );
  },
);

it.effect(
  "opens an Item's existing Literature Note and offers no note creation",
  () => {
    const workspace = new MemoryWorkspace();
    return Effect.gen(function* () {
      const navigation = yield* LiteratureNoteNavigation;
      expect(Option.isNone(navigation.create)).toBe(true);
      yield* navigation.open(
        { path: "Papers/Lovelace 2020.md", basename: "Lovelace 2020" },
        "tab",
      );
      expect(workspace.opened).toMatchObject([
        { linktext: "Papers/Lovelace 2020.md", sourcePath: "", newLeaf: "tab" },
      ]);
    }).pipe(
      Effect.provide(
        layerOf<LiteratureNoteNavigation, never>(LiteratureNoteNavigation).pipe(
          Layer.provide(layerWorkspaceFrom(workspace)),
        ),
      ),
    );
  },
);

it.effect(
  "opens the Literature Note of an Item key, and tells the user that creation needs the desktop app where the Item has none",
  () => {
    const workspace = new MemoryWorkspace();
    const notifier = testNotifier();
    const note = stubService<TFile>("TFile", { path: "Papers/Lovelace.md" });
    return Effect.gen(function* () {
      const navigation = yield* LiteratureNoteNavigation;
      yield* navigation.openItem("ABCD2345", "tab");
      expect(workspace.opened).toMatchObject([
        { linktext: "Papers/Lovelace.md", sourcePath: "", newLeaf: "tab" },
      ]);
      expect(notifier.notices).toEqual([]);
      yield* navigation.openItem("WXYZ2345", "tab");
      expect(workspace.opened).toHaveLength(1);
      expect(notifier.notices).toHaveLength(1);
    }).pipe(
      Effect.provide(
        layerOf<LiteratureNoteNavigation, never>(LiteratureNoteNavigation).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              layerUnreadViewServices,
              layerHost({ workspace }),
              notifier.layer,
              Layer.mock(NoteIndex, {
                whenIndexed: Effect.void,
                getNotesByItemKey: (key) =>
                  Effect.succeed(key === "ABCD2345" ? [note] : []),
              }),
            ),
          ),
        ),
      ),
    );
  },
);
