import { expect, it } from "@effect/vitest";
import type { Context } from "effect";
import { Effect, Layer, Option, Stream } from "effect";
// @vitest-environment happy-dom
import type { TFile } from "obsidian";
import { vi } from "vitest";

import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { CitekeyNoteActions } from "@zotlit/citations/obsidian/citekey-editor/note-actions.ts";
import type { Item } from "@zotlit/db";
import { LibraryViewHost } from "@zotlit/library-view/obsidian/library/host-port.ts";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { viewOf } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { AnnotationViewLink } from "@zotlit/query-views/obsidian/annot-view/annotation-view-link.ts";
import {
  LiteratureNoteNavigation,
  NoteReplacedKeys,
} from "@zotlit/query-views/obsidian/query-view/note-ports.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import type { SourceIdentity } from "@zotlit/zotero-reads/contract/source-identity.ts";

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

it.effect("gives no vault folder on disk", () =>
  Effect.gen(function* () {
    const vaultDiskOption = yield* VaultDiskOption;
    expect(Option.isNone(vaultDiskOption)).toBe(true);
  }).pipe(
    Effect.provide(
      layerOf(VaultDiskOption).pipe(Layer.provide(testNotifier().layer)),
    ),
  ),
);

it.effect(
  "gives a ready Zotero preference snapshot without a local Zotero",
  () =>
    Effect.gen(function* () {
      const pref = yield* ZoteroPref;
      const current = yield* pref.current;
      expect(current).toMatchObject({
        state: "ready",
        httpPort: null,
        dataDir: "",
        databasePath: "",
      });
      const [first] = yield* Stream.runCollect(Stream.take(pref.changes, 1));
      expect(first).toBe(current);
      const companionInstalled = yield* pref.companionInstalled;
      expect(companionInstalled).toBe(false);
      const error = yield* Effect.flip(pref.profilesRoot);
      expect(error).toMatchObject({
        reason: { _tag: "NotFound" },
      });
    }).pipe(
      Effect.provide(
        layerOf(ZoteroPref).pipe(Layer.provide(testNotifier().layer)),
      ),
    ),
);

it.effect("reports the local server as unavailable", () =>
  Effect.gen(function* () {
    const server = yield* LocalServer;
    const availableResult = yield* server.available;
    expect(availableResult).toBe(false);
    const effectivePort = yield* server.effectivePort;
    expect(effectivePort).toBeNull();
    const [available] = yield* Stream.runCollect(
      Stream.take(server.availableChanges, 1),
    );
    expect(available).toBe(false);
  }).pipe(
    Effect.provide(
      layerOf(LocalServer).pipe(Layer.provide(testNotifier().layer)),
    ),
  ),
);

it.effect(
  "gives the Library View no Welcome, and the status of the online library as its recovery",
  () => {
    const source = stubService<LibrarySource["Service"]>("LibrarySource", {
      viewChanges: Stream.concat(
        Stream.succeed(
          viewOf({
            selected: "web-api",
            status: { kind: "no-key" },
            replace: null,
            removal: false,
          }),
        ),
        Stream.never,
      ),
    });
    return Effect.gen(function* () {
      const { welcome, recovery } = yield* LibraryViewHost;
      expect(Option.isNone(welcome)).toBe(true);
      const status =
        recovery.kind === "online-library" ? recovery.status : Stream.empty;
      const [sentence] = yield* Stream.runCollect(Stream.take(status, 1));
      expect(sentence).toBe(m.settings_online_status_no_key());
    }).pipe(
      Effect.provide(
        layerOf<LibraryViewHost, LibrarySource>(LibraryViewHost).pipe(
          Layer.provide(Layer.succeed(LibrarySource, source)),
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
      expect(notifier.notices.map(({ messages }) => messages[0])).toEqual([
        m.notice_note_creation_desktop_only(),
      ]);
    }).pipe(
      Effect.provide(
        layerOf(CitekeyNoteActions).pipe(Layer.provide(notifier.layer)),
      ),
    );
  },
);

const libraryOf = (identity: Effect.Effect<SourceIdentity, DbUnavailable>) =>
  Layer.succeed(
    LibrarySource,
    stubService<LibrarySource["Service"]>("LibrarySource", {
      reads: stubService<LibrarySource["Service"]["reads"]>("ZoteroReads", {
        SourceIdentity: (() =>
          identity) as LibrarySource["Service"]["reads"]["SourceIdentity"],
      }),
    }),
  );

const ANNOTATION: OpenTarget = {
  kind: "annotation",
  attachmentKey: "LINKURL2",
  annotationKey: "FDRFQ7C2",
  pageIndex: 1,
  pageLabel: "2",
};

const openOnMobile = (
  target: OpenTarget,
  identity: Effect.Effect<SourceIdentity, DbUnavailable>,
) => {
  const notifier = testNotifier();
  return Effect.gen(function* () {
    yield* (yield* TargetOpener).open(target, false);
    return notifier.notices.map(({ messages }) => messages[0]);
  }).pipe(
    Effect.provide(
      layerOf<TargetOpener, Notifier | LibrarySource>(TargetOpener).pipe(
        Layer.provide([notifier.layer, libraryOf(identity)]),
      ),
    ),
  );
};

it.effect(
  "offers an item of the personal library on the zotero.org page of the synced account",
  () =>
    Effect.gen(function* () {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const [notice] = yield* openOnMobile(
        ANNOTATION,
        Effect.succeed({
          kind: "web-api",
          id: "web-api:7654321",
          userID: 7654321,
          username: "Sandbox Reader",
        }),
      );
      const content = noticeContentOf(notice);
      expect(content.title).toBe(m.notice_open_mobile_unsupported());
      content.actions?.[0]?.run();
      expect(open).toHaveBeenCalledWith(
        "https://www.zotero.org/sandbox_reader/items/LINKURL2",
      );
      open.mockRestore();
    }),
);

it.effect(
  "tells the user that Mobile cannot open the attachment when the account is unknown",
  () =>
    Effect.gen(function* () {
      const unknownAccountNotices = yield* openOnMobile(
        { kind: "attachment", attachmentKey: "LINKURL2" },
        Effect.fail(DbUnavailable.make({ message: "closed" })),
      );
      expect(unknownAccountNotices).toEqual([
        m.notice_open_mobile_unsupported(),
      ]);
      const invalidKeyNotices = yield* openOnMobile(
        { kind: "attachment", attachmentKey: "not a key" },
        cannotFail("An invalid attachment key needs no read", "read"),
      );
      expect(invalidKeyNotices).toEqual([]);
    }),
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
      expect(notifier.notices.map(({ messages }) => messages[0])).toEqual([
        m.notice_note_creation_desktop_only(),
      ]);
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

it.effect("reports no key of a note as replaced by the Note Feature", () =>
  Effect.gen(function* () {
    const keys = yield* (yield* NoteReplacedKeys).replacedKeys(
      stubService<TFile>("TFile", { path: "Note.md" }),
    );
    expect([...keys]).toEqual([]);
  }).pipe(Effect.provide(layerOf<NoteReplacedKeys, never>(NoteReplacedKeys))),
);

it.effect("offers no link to the Annotation View", () =>
  Effect.gen(function* () {
    expect(Option.isNone((yield* AnnotationViewLink).showItem)).toBe(true);
  }).pipe(
    Effect.provide(layerOf<AnnotationViewLink, never>(AnnotationViewLink)),
  ),
);
