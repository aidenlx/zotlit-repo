import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  PubSub,
  Scope,
  Stream,
} from "effect";
import type { App, ObsidianProtocolData, WorkspaceLeaf } from "obsidian";
import { Keymap, SuggestModal, TFile } from "obsidian";
import type { MockInstance } from "vitest";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it as vitestIt,
  vi,
} from "vitest";

import type { ObsidianOpenableAttachment } from "@zotlit/annotations/core/attachment-open/resolve.ts";
import { attachmentLink } from "@zotlit/annotations/desktop/attachment-open/link.ts";
import type { AttachmentLinkPorts } from "@zotlit/annotations/desktop/attachment-open/link.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { Attachment, getItemDisplayRefByID, Library } from "@zotlit/db";
import { rowInstant } from "@zotlit/db-testing";
import { showInLibraryLink } from "@zotlit/library-view/obsidian/library/show-in-library-link.ts";
import { NoteFeature } from "@zotlit/notes/desktop/note-feature/service.ts";
import { NoteImporter } from "@zotlit/notes/desktop/note-import/service.ts";
import type { NoteImportView } from "@zotlit/notes/desktop/note-import/view.ts";
import {
  noteLinks,
  registerNoteLinkRequests,
} from "@zotlit/notes/desktop/protocol/handlers.ts";
import type { NoteLinkPorts } from "@zotlit/notes/desktop/protocol/handlers.ts";
import { NoteLinkOutcome } from "@zotlit/notes/desktop/protocol/outcome.ts";
import type { ResolvedProfile } from "@zotlit/notes/obsidian/profile/bindings.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import type { LiteratureNoteProfile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { layerTestVaultDisk } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault-disk.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { Notice } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import type {
  ImportNotesRequest,
  UpdateManyRequest,
} from "@zotlit/plugin-services/core/local-server/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { LinkOutcome } from "@zotlit/plugin-services/obsidian/protocol/outcome.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { layerProtocolHandlers } from "@zotlit/plugin-shell/obsidian/protocol.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { EXPLORER_VIEW_TYPE } from "@zotlit/template-workbench/desktop/data-explorer/view.tsx";
import { workbenchLinks } from "@zotlit/template-workbench/desktop/protocol/handlers.ts";
import { readsAnswering } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadsApi,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";

import { features } from "./features.ts";

type LinkDeps = NoteLinkPorts & AttachmentLinkPorts;

const SOURCE_ID = "abc12345";

type ItemDisplayRef = NonNullable<ReturnType<typeof getItemDisplayRefByID>>;
type DisplayRefSlice = { itemID: number; ref: ItemDisplayRef | null }[];

const reads = {
  DisplayRefs: vi.fn((_input: Parameters<ZoteroReadsApi["DisplayRefs"]>[0]) =>
    Stream.make<DisplayRefSlice[]>([]),
  ),
  AttachmentsAt: vi.fn(
    (_input: Parameters<ZoteroReadsApi["AttachmentsAt"]>[0]) =>
      Effect.succeed<readonly Attachment[]>([]),
  ),
  Libraries: vi.fn((_input: Parameters<ZoteroReadsApi["Libraries"]>[0]) =>
    Effect.succeed<Library[]>([
      {
        libraryID: 1,
        version: 0,
        clientVersion: null,
        type: "user",
        groupID: null,
        name: null,
      },
      {
        libraryID: 12,
        version: 0,
        clientVersion: null,
        type: "group",
        groupID: 7,
        name: "Reading group",
      },
    ]),
  ),
  ScopeItemIDs: vi.fn((_input: Parameters<ZoteroReadsApi["ScopeItemIDs"]>[0]) =>
    Effect.succeed<number[] | null>([5, 6]),
  ),
  NoteRefs: vi.fn(
    (
      _input: Parameters<ZoteroReadsApi["NoteRefs"]>[0],
    ): ReturnType<ZoteroReadsApi["NoteRefs"]> => Stream.empty,
  ),
};
const readsApi = readsAnswering({
  DisplayRefs: (input) => reads.DisplayRefs(input),
  AttachmentsAt: (input) => reads.AttachmentsAt(input),
  Libraries: (input) => reads.Libraries(input),
  ScopeItemIDs: (input) => reads.ScopeItemIDs(input),
  NoteRefs: (input) => reads.NoteRefs(input),
});

function refOf(ref: ItemDisplayRef): void {
  reads.DisplayRefs.mockReturnValue(
    Stream.make<DisplayRefSlice[]>([{ itemID: ref.itemID, ref }]),
  );
}

function attachmentsAt(attachments: readonly Attachment[]): void {
  reads.AttachmentsAt.mockReturnValue(Effect.succeed(attachments));
}

function pdfOf(itemID: number, key: string): Attachment {
  return stubService<Attachment>("Attachment", {
    itemID,
    key,
    indexedKey: key,
    path: `storage:${key}.pdf`,
    linkMode: 0,
    contentType: "application/pdf",
  });
}

const REF: ItemDisplayRef = {
  itemID: 1,
  libraryID: 1,
  key: "ABCD2345",
  groupID: null,
  indexedKey: "ABCD2345",
  title: "Alpha",
};

const PROFILE = "Bk3Qn7XvT2Lp" as ProfileId;
const resolveProfile = vi.fn<Profile["Service"]["resolveProfile"]>((selector) =>
  Effect.succeed(
    selector === PROFILE
      ? stubService<ResolvedProfile>("ResolvedProfile", { selector })
      : undefined,
  ),
);
const noteFile = Object.assign(new TFile(), { path: "notes/alpha.md" });
const resolveCompanionNote = vi.fn<
  NoteFeature["Service"]["resolveCompanionNote"]
>(() => Effect.succeed({ outcome: "existing", files: [noteFile] }));
const updateNote = vi.fn<NoteFeature["Service"]["updateNote"]>(() =>
  Effect.succeed({ bodyUpdated: true, duplicateRegionCount: 0 }),
);

const openBatchModal = vi.fn<NoteImportView["openBatchModal"]>();
const noteImportView = stubService<NoteImportView>("NoteImportView", {
  openBatchModal: (options) => openBatchModal(options),
});

const handlers = new Map<
  string,
  (data: ObsidianProtocolData) => Fiber.Fiber<unknown>
>();

function protocolData(
  action: string,
  query: Record<string, string> = {},
): ObsidianProtocolData {
  return { action, ...query };
}

function appStub(members: Partial<App> = {}): App {
  const app = stubService<App>("App", members);
  Object.defineProperty(app, "$$typeof", { value: undefined });
  Object.defineProperty(app, "nodeType", { value: undefined });
  Object.defineProperty(app, "tagName", { value: undefined });
  Object.defineProperty(app, "nodeName", { value: undefined });
  return app;
}

interface Setup {
  readonly deps?: Partial<LinkDeps>;
  readonly opener?: Pick<TargetOpener["Service"], "open">;
  readonly state?: ZoteroReadsState["state"];
  readonly updateManyRequests?: Stream.Stream<UpdateManyRequest>;
  readonly importNotesRequests?: Stream.Stream<ImportNotesRequest>;
  readonly files?: ReadonlyMap<string, TFile>;
  readonly workspace?: MemoryWorkspace;
  readonly getFileByPath?: (path: string) => Effect.Effect<TFile | null>;
  readonly whenIndexed?: Effect.Effect<void>;
  readonly importedNotes?: readonly TFile[];
  readonly source?: LibrarySourceKind;
}

const shownInLibrary: string[] = [];

function servicesFor(setup: Setup = {}) {
  return Layer.mergeAll(
    setup.source
      ? Layer.succeed(
          LibrarySource,
          stubService<LibrarySource["Service"]>("LibrarySource", {
            active: setup.source,
          }),
        )
      : Layer.empty,
    Layer.mock(Template, {}),
    Layer.mock(FileManager, {}),
    Layer.succeed(
      FileSystem.FileSystem,
      stubService<FileSystem.FileSystem>("FileSystem", {}),
    ),
    Layer.mock(ZoteroPref, {
      current: Effect.succeed(
        stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
          sourceId: SOURCE_ID,
          acceptedSourceIds: [SOURCE_ID],
          dataDir: "/data",
          baseAttachmentPath: null,
        }),
      ),
    }),
    Layer.mock(ZoteroReads, {
      current: Effect.succeed(
        stubService<ZoteroReadsState>("ZoteroReadsState", {
          state: setup.state ?? "ready",
          served: false,
        }),
      ),
      changes: Stream.make(
        stubService<ZoteroReadsState>("ZoteroReadsState", {
          state: setup.state ?? "ready",
          served: false,
        }),
      ),
      reads: readsApi,
      snapshot: Effect.succeed(readsApi),
    }),
    Layer.mock(LocalServer, {
      updateManyRequests: setup.updateManyRequests ?? Stream.empty,
      importNotesRequests: setup.importNotesRequests ?? Stream.empty,
    }),
    Layer.mock(UseLedger, { withoutNoteUse: (_file, open) => open }),
    Layer.mock(ShowInLibrary, {
      show: (indexedKey) =>
        Effect.sync(() => {
          shownInLibrary.push(indexedKey);
        }),
    }),
    Layer.mock(NoteIndex, {
      whenIndexed: setup.whenIndexed ?? Effect.void,
      getImportedNoteByNoteKey: () =>
        Effect.succeed([...(setup.importedNotes ?? [])]),
    }),
    Layer.mock(LibraryScope, {}),
    Layer.mock(MetadataCache, {}),
    Layer.mock(NoteFeature, { resolveCompanionNote, updateNote }),
    Layer.mock(NoteImporter, {}),
    Layer.mock(PluginSettings, {}),
    Layer.mock(Profile, {
      resolveProfile,
      profiles: Effect.succeed([
        stubService<LiteratureNoteProfile>("LiteratureNoteProfile", {
          id: PROFILE,
        }),
      ]),
    }),
    Layer.mock(TargetOpener, setup.opener ?? {}),
    Layer.mock(Vault, {
      getFileByPath:
        setup.getFileByPath ??
        ((path: string) => Effect.succeed(setup.files?.get(path) ?? null)),
    }),
    testNotifier().layer,
    layerWorkspaceFrom(setup.workspace ?? new MemoryWorkspace()),
    layerTestObsidianEnv({ os: "win32" }),
    layerTestVaultDisk({ basePath: "/vault" }),
  );
}

function linksOf(deps: LinkDeps) {
  const ports = Effect.succeed(deps);
  return [
    attachmentLink(ports),
    ...noteLinks(ports),
    ...workbenchLinks(),
    showInLibraryLink,
  ];
}

function depsOf(setup: Setup): LinkDeps {
  return stubService<LinkDeps>("LinkDeps", {
    noteImportView,
    bridge: stubService<LinkDeps["bridge"]>("EffectBridge", {}),
    app: appStub(),
    ...setup.deps,
  });
}

const recordingHost = () =>
  testPluginHost({
    registerObsidianProtocolHandler: (action, handler) => {
      handlers.set(action, handler);
    },
  });

const register = Effect.fn("register")(function* (setup: Setup = {}) {
  const deps = depsOf(setup);
  const context = yield* Layer.build(
    Layer.merge(servicesFor(setup), recordingHost().layer),
  );
  yield* Layer.build(layerProtocolHandlers(linksOf(deps))).pipe(
    Effect.provide(context),
  );
  return yield* registerNoteLinkRequests(Effect.succeed(deps)).pipe(
    Effect.provide(context),
  );
});

const dispatch = Effect.fn("dispatch")(function* (
  action: string,
  query: Record<string, string> = {},
) {
  const handler = handlers.get(action);
  if (!handler)
    return yield* cannotFail(
      "The test registers each dispatched action",
      action,
    );
  const fiber = handler(
    protocolData(action, { "source-id": SOURCE_ID, ...query }),
  );
  if (!Fiber.isFiber(fiber))
    return yield* cannotFail("Each link handler answers with a fiber", fiber);
  return yield* Fiber.join(fiber);
});

beforeEach(() => {
  handlers.clear();
  shownInLibrary.length = 0;
  resolveProfile.mockClear();
  resolveCompanionNote.mockClear();
  updateNote.mockClear();
  openBatchModal.mockReset();
  reads.Libraries.mockClear();
  reads.ScopeItemIDs.mockClear();
  reads.DisplayRefs.mockReset();
  reads.AttachmentsAt.mockReset();
});

describe("single-note protocol links", () => {
  it.effect.each(["open", "update"] as const)(
    "routes %s through the shared Companion flow with its URL Profile",
    (action) =>
      Effect.gen(function* () {
        refOf(REF);
        const workspace = new MemoryWorkspace();
        yield* register({ workspace });
        yield* dispatch(`zotlit/${action}`, {
          item: "1",
          profile: PROFILE,
        });
        expect(resolveCompanionNote).toHaveBeenCalledExactlyOnceWith(
          REF.indexedKey,
          { profile: PROFILE },
        );
        expect(workspace.opened.map(({ linktext }) => linktext)).toEqual([
          noteFile.path,
        ]);
        expect(updateNote.mock.calls).toEqual(
          action === "update"
            ? [[noteFile, { indexedKey: REF.indexedKey, scope: "full" }]]
            : [],
        );
      }),
  );
});

describe("paneType", () => {
  it.effect("routes an explore link's paneType to the explorer", () =>
    Effect.gen(function* () {
      refOf(REF);
      const setViewState = vi.fn<WorkspaceLeaf["setViewState"]>(async () => {});
      const workspace = new MemoryWorkspace();
      workspace.getLeaf = (pane) => {
        workspace.leafRequests.push(pane);
        return stubService<WorkspaceLeaf>("WorkspaceLeaf", { setViewState });
      };
      yield* register({ workspace });
      yield* dispatch("zotlit/explore", { item: "1", paneType: "window" });
      expect(workspace.leafRequests).toEqual(["window"]);
      expect(setViewState).toHaveBeenCalledExactlyOnceWith({
        type: EXPLORER_VIEW_TYPE,
        active: true,
        state: { itemIndexedKey: "ABCD2345", anchorAnnotationKey: undefined },
      });
    }),
  );

  it.effect("routes the link's paneType to the Companion flow", () =>
    Effect.gen(function* () {
      refOf(REF);
      const workspace = new MemoryWorkspace();
      yield* register({ workspace });
      yield* dispatch("zotlit/open", { item: "1", paneType: "split" });
      expect(workspace.opened.map(({ newLeaf }) => newLeaf)).toEqual(["split"]);
      expect(updateNote).not.toHaveBeenCalled();
    }),
  );
});

describe("show-in-library protocol link", () => {
  it.effect("shows the Item its Indexed Key names in the Library View", () =>
    Effect.gen(function* () {
      yield* register();
      const outcome = yield* dispatch("zotlit/show-in-library", {
        "item-key": "ABCD2345g7",
      });
      expect(shownInLibrary).toEqual(["ABCD2345g7"]);
      expect(outcome).toEqual(LinkOutcome.Opened());
    }),
  );

  it.effect("refuses a link whose key is not an Indexed Key", () =>
    Effect.gen(function* () {
      yield* register();
      const outcome = yield* dispatch("zotlit/show-in-library", {
        "item-key": "not a key",
      });
      expect(shownInLibrary).toEqual([]);
      expect(outcome).toEqual(LinkOutcome.InvalidLink());
    }),
  );
});

describe("open-attachment protocol link", () => {
  const app = appStub();
  const opener = {
    open: vi.fn(() => Effect.succeed({ kind: "reader" as const })),
  };
  beforeEach(() => opener.open.mockClear());

  const registerOpener = (state?: ZoteroReadsState["state"]) =>
    register({
      deps: {
        app,
        bridge: stubService<LinkDeps["bridge"]>("EffectBridge", {
          runAndForget: () => {},
        }),
      },
      opener,
      state,
    });

  let pickers: MockInstance<
    (this: SuggestModal<ObsidianOpenableAttachment>) => void
  >;
  beforeEach(() => {
    pickers = vi.spyOn(SuggestModal.prototype, "open");
  });
  afterEach(() => pickers.mockRestore());

  it.effect("treats the id as the Attachment itself when it names one", () =>
    Effect.gen(function* () {
      attachmentsAt([pdfOf(9, "ATCH2345")]);
      yield* registerOpener();

      yield* dispatch("zotlit/open-attachment", { item: "9" });

      expect(reads.AttachmentsAt).toHaveBeenCalledExactlyOnceWith({
        itemID: 9,
      });
      expect(opener.open).toHaveBeenCalledExactlyOnceWith(
        { kind: "attachment", attachmentKey: "ATCH2345" },
        false,
      );
    }),
  );

  it.effect(
    "falls back to the item's own Attachments when the id names a regular item",
    () =>
      Effect.gen(function* () {
        attachmentsAt([pdfOf(2, "ATCH6789")]);
        yield* registerOpener();

        yield* dispatch("zotlit/open-attachment", { item: "42" });

        expect(reads.AttachmentsAt).toHaveBeenCalledExactlyOnceWith({
          itemID: 42,
        });
        expect(opener.open).toHaveBeenCalledExactlyOnceWith(
          { kind: "attachment", attachmentKey: "ATCH6789" },
          false,
        );
      }),
  );

  it.effect(
    "tells the user that the item has no PDF when nothing resolves to an Obsidian-Openable Attachment",
    () =>
      Effect.gen(function* () {
        attachmentsAt([]);
        const shown = Notice.instances.length;
        yield* registerOpener();

        yield* dispatch("zotlit/open-attachment", { item: "42" });

        expect(
          Notice.instances.slice(shown).map(({ message }) => message),
        ).toEqual([m.notice_no_pdf_attachment()]);
        expect(opener.open).not.toHaveBeenCalled();
        expect(pickers).not.toHaveBeenCalled();
      }),
  );

  it.effect("resolves no Attachments while the database is not ready", () =>
    Effect.gen(function* () {
      yield* registerOpener("degraded");

      const dispatchResult = yield* dispatch("zotlit/open-attachment", {
        item: "9",
      });
      expect(dispatchResult).toEqual(LinkOutcome.DatabaseUnavailable());

      expect(reads.AttachmentsAt).not.toHaveBeenCalled();
      expect(opener.open).not.toHaveBeenCalled();
      expect(pickers).not.toHaveBeenCalled();
    }),
  );

  it.effect("offers no event, so the picker is always the Suggest modal", () =>
    Effect.gen(function* () {
      attachmentsAt([pdfOf(9, "ATCH2345"), pdfOf(10, "ATCH6789")]);
      yield* registerOpener();

      yield* dispatch("zotlit/open-attachment", { item: "9" });

      expect(pickers).toHaveBeenCalledOnce();
      const [picker] = pickers.mock.contexts;
      expect(picker!.app).toBe(app);
      expect(
        (yield* Effect.promise(async () => picker!.getSuggestions(""))).map(
          ({ indexedKey }) => indexedKey,
        ),
      ).toEqual(["ATCH2345", "ATCH6789"]);
      expect(opener.open).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    "opens a picked row in the pane the pick asked for when the link names none",
    () =>
      Effect.gen(function* () {
        attachmentsAt([pdfOf(9, "ATCH2345"), pdfOf(10, "ATCH6789")]);
        using _pane = vi.spyOn(Keymap, "isModEvent").mockReturnValue("tab");
        yield* registerOpener();

        yield* dispatch("zotlit/open-attachment", { item: "9" });

        const [picker] = pickers.mock.contexts;
        const [, picked] = yield* Effect.promise(async () =>
          picker!.getSuggestions(""),
        );
        picker!.onChooseSuggestion(
          picked!,
          stubService<MouseEvent>("MouseEvent", {}),
        );
        expect(opener.open).toHaveBeenCalledExactlyOnceWith(
          { kind: "attachment", attachmentKey: "ATCH6789" },
          "tab",
        );
      }),
  );

  it.effect(
    "honors the link's paneType even for a single Attachment that would open directly",
    () =>
      Effect.gen(function* () {
        attachmentsAt([pdfOf(9, "ATCH2345")]);
        yield* registerOpener();

        yield* dispatch("zotlit/open-attachment", {
          item: "9",
          paneType: "split",
        });

        expect(opener.open).toHaveBeenCalledExactlyOnceWith(
          { kind: "attachment", attachmentKey: "ATCH2345" },
          "split",
        );
      }),
  );
});

describe("layerProtocolHandlers", () => {
  it.effect(
    "registers the handlers on the plugin host, and runs them on the layer's services",
    () =>
      Effect.gen(function* () {
        yield* Layer.build(
          layerProtocolHandlers(
            noteLinks(
              Effect.map(scopedBridge, (bridge) =>
                stubService<NoteLinkPorts>("NoteLinkPorts", {
                  noteImportView,
                  app: appStub(),
                  bridge,
                }),
              ),
            ),
          ).pipe(
            Layer.provide(Layer.merge(recordingHost().layer, servicesFor())),
          ),
        );

        yield* dispatch("zotlit/update-all");

        expect(reads.ScopeItemIDs).toHaveBeenCalledExactlyOnceWith({
          kind: "literature-items",
          libraryID: 1,
        });
        expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
          objectContaining({ total: 2 }),
        );
      }),
  );

  vitestIt(
    "registers every action the Zotero side, the notes, the cloud pages, the sign-in and the sign-out link to, once",
    () => {
      const actions = features.flatMap((feature) =>
        feature.protocol.map(({ action }) => action),
      );
      expect(actions.toSorted()).toEqual(
        [
          "zotlit-auth",
          "zotlit-auth/callback",
          "zotlit-auth/signed-out",
          "zotlit/explore",
          "zotlit/import-all-notes",
          "zotlit/import-note",
          "zotlit/import-notes",
          "zotlit/open",
          "zotlit/open-attachment",
          "zotlit/show-in-library",
          "zotlit/update",
          "zotlit/update-all",
          "zotlit/update-many",
        ].toSorted(),
      );
    },
  );
});

describe("library-wide protocol links", () => {
  it.effect("passes the named group as an exact update target", () =>
    Effect.gen(function* () {
      yield* register();

      yield* dispatch("zotlit/update-all", {
        library: "7",
        collection: "ABCD2345",
      });

      expect(reads.ScopeItemIDs).toHaveBeenCalledExactlyOnceWith({
        kind: "literature-items",
        libraryID: 12,
        collectionKey: "ABCD2345",
      });
      expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
        objectContaining({
          total: 2,
          text: objectContaining({ title: m.batch_update_title() }),
        }),
      );
    }),
  );

  it.effect("keeps a link without a library parameter on My Library", () =>
    Effect.gen(function* () {
      yield* register();

      yield* dispatch("zotlit/update-all");

      expect(reads.ScopeItemIDs).toHaveBeenCalledExactlyOnceWith({
        kind: "literature-items",
        libraryID: 1,
      });
      expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
        objectContaining({ total: 2 }),
      );
    }),
  );

  it.effect(
    "ends an update-all link with the outcome its update ended with",
    () =>
      Effect.gen(function* () {
        reads.ScopeItemIDs.mockReturnValueOnce(Effect.succeed([]));
        yield* register();

        const outcome = yield* dispatch("zotlit/update-all", { library: "7" });

        expect(outcome).toEqual(
          NoteLinkOutcome.UpdateAll({
            exit: Exit.succeed({ outcome: "empty-selection" }),
          }),
        );
      }),
  );

  it.effect("ends an update-all link with its update's failure", () =>
    Effect.gen(function* () {
      yield* register({
        whenIndexed: cannotFail(
          "The test makes the note index fail",
          new Error("index failed"),
        ),
      });

      const outcome = yield* dispatch("zotlit/update-all", { library: "7" });

      expect(
        NoteLinkOutcome.$is("UpdateAll")(outcome) &&
          Exit.isFailure(outcome.exit),
      ).toBe(true);
    }),
  );

  it.effect("passes the named group as an exact import target", () =>
    Effect.gen(function* () {
      yield* register();

      yield* dispatch("zotlit/import-all-notes", {
        library: "7",
        collection: "ABCD2345",
      });

      expect(reads.ScopeItemIDs).toHaveBeenCalledExactlyOnceWith({
        kind: "notes",
        libraryID: 12,
        collectionKey: "ABCD2345",
      });
      expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
        objectContaining({ total: 2 }),
      );
    }),
  );

  it.effect(
    "keeps an import link without a library parameter on My Library",
    () =>
      Effect.gen(function* () {
        yield* register();

        yield* dispatch("zotlit/import-all-notes");

        expect(reads.ScopeItemIDs).toHaveBeenCalledExactlyOnceWith({
          kind: "notes",
          libraryID: 1,
        });
        expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
          objectContaining({ total: 2 }),
        );
      }),
  );
});

describe("refused protocol links", () => {
  it.effect.each([
    ["zotlit/open", { item: "1" }],
    ["zotlit/update", { item: "1" }],
    ["zotlit/update-many", { items: "1,2" }],
    ["zotlit/import-note", { item: "1", mode: "child" }],
    ["zotlit/import-notes", { items: "1,2", mode: "child" }],
    ["zotlit/open-attachment", { item: "9" }],
    ["zotlit/explore", { item: "1" }],
    ["zotlit/update-all", { library: "7" }],
    ["zotlit/import-all-notes", { library: "7" }],
  ] as const)(
    "refuses %s, an action on library content launched from Zotero on this computer, while the online library is the source",
    ([action, query]) =>
      Effect.gen(function* () {
        refOf(REF);
        yield* register({ source: "web-api" });

        const dispatchResult = yield* dispatch(action, query);
        expect(dispatchResult).toEqual(LinkOutcome.NeedsLocalZotero());
        expect(reads.DisplayRefs).not.toHaveBeenCalled();
        expect(reads.AttachmentsAt).not.toHaveBeenCalled();
        expect(openBatchModal).not.toHaveBeenCalled();
      }),
  );

  it.effect("reads no item for a query that does not parse", () =>
    Effect.gen(function* () {
      yield* register();

      const dispatchResult = yield* dispatch("zotlit/open", { item: "x" });
      expect(dispatchResult).toEqual(LinkOutcome.InvalidLink());

      expect(reads.DisplayRefs).not.toHaveBeenCalled();
    }),
  );

  it.effect("ignores a link from another Zotero", () =>
    Effect.gen(function* () {
      refOf(REF);
      yield* register();

      const dispatchResult = yield* dispatch("zotlit/open", {
        item: "1",
        "source-id": "ffff0000",
      });
      expect(dispatchResult).toEqual(LinkOutcome.ForeignSource());

      expect(reads.DisplayRefs).not.toHaveBeenCalled();
      expect(resolveCompanionNote).not.toHaveBeenCalled();
    }),
  );

  it.effect("reads no item when the database is not ready", () =>
    Effect.gen(function* () {
      yield* register({ state: "degraded" });

      const dispatchResult = yield* dispatch("zotlit/open", { item: "1" });
      expect(dispatchResult).toEqual(LinkOutcome.DatabaseUnavailable());

      expect(reads.DisplayRefs).not.toHaveBeenCalled();
    }),
  );

  it.effect("opens no note for an id with no live item", () =>
    Effect.gen(function* () {
      yield* register();

      const dispatchResult = yield* dispatch("zotlit/open", { item: "5" });
      expect(dispatchResult).toEqual(LinkOutcome.ItemNotFound());

      expect(resolveCompanionNote).not.toHaveBeenCalled();
    }),
  );

  it.effect("refuses a pushed Profile ID that names no Profile", () =>
    Effect.gen(function* () {
      const requests = yield* PubSub.unbounded<UpdateManyRequest>();
      const registration = yield* register({
        updateManyRequests: Stream.fromPubSub(requests),
      });
      const outcome = yield* Stream.runHead(registration.outcomes).pipe(
        Effect.forkChild({ startImmediately: true }),
      );

      yield* PubSub.publish(requests, {
        items: [1, 2],
        scope: "full",
        profileId: "not-a-profile",
      });

      const outcomeResult = yield* Fiber.join(outcome);
      expect(outcomeResult).toEqual(
        Option.some(NoteLinkOutcome.UnknownProfile({ text: "not-a-profile" })),
      );
      expect(openBatchModal).not.toHaveBeenCalled();
    }),
  );
});

describe("batch protocol links", () => {
  it.effect(
    "hands an update-many link's ids, scope and Profile to the batch runner",
    () =>
      Effect.gen(function* () {
        yield* register();

        yield* dispatch("zotlit/update-many", {
          items: "3,4,3",
          scope: "metadata",
          profile: "Bk3Qn7XvT2Lp",
        });

        expect(resolveProfile).toHaveBeenCalledExactlyOnceWith(PROFILE);
        expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
          objectContaining({ total: 2 }),
        );
        const [{ text }] = openBatchModal.mock.calls[0]!;
        expect(text.confirmIntro({ actionable: 2, notFound: 0 })).toBe(
          m.batch_update_existing_confirm_intro({ count: 2 }),
        );
      }),
  );

  it.effect(
    "ends an update-many link with the outcome its update ended with",
    () =>
      Effect.gen(function* () {
        yield* register({ state: "degraded" });

        const outcome = yield* dispatch("zotlit/update-many", { items: "3,4" });

        expect(outcome).toEqual(
          NoteLinkOutcome.UpdateMany({
            exit: Exit.succeed({ outcome: "db-unavailable" }),
          }),
        );
      }),
  );

  it.effect("ends an update-many link with its update's failure", () =>
    Effect.gen(function* () {
      yield* register({
        whenIndexed: cannotFail(
          "The test makes the note index fail",
          new Error("index failed"),
        ),
      });

      const outcome = yield* dispatch("zotlit/update-many", { items: "3,4" });

      expect(
        NoteLinkOutcome.$is("UpdateMany")(outcome) &&
          Exit.isFailure(outcome.exit),
      ).toBe(true);
    }),
  );

  it.effect("imports the one item an import-note link names", () =>
    Effect.gen(function* () {
      yield* register();

      yield* dispatch("zotlit/import-note", { item: "8", mode: "child" });

      expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
        objectContaining({
          total: 1,
          text: objectContaining({
            title: m.batch_import_child_title(),
          }),
        }),
      );
    }),
  );

  it.effect("imports the items an import-notes link names", () =>
    Effect.gen(function* () {
      yield* register();

      yield* dispatch("zotlit/import-notes", { items: "8,9", mode: "note" });

      expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
        objectContaining({
          total: 2,
          text: objectContaining({ title: m.batch_import_title() }),
        }),
      );
    }),
  );

  it.effect("opens no import while the database is not ready", () =>
    Effect.gen(function* () {
      yield* register({ state: "degraded" });

      const outcome = yield* dispatch("zotlit/import-note", {
        item: "8",
        mode: "note",
      });

      expect(outcome).toEqual(
        NoteLinkOutcome.ImportNotes({
          exit: Exit.succeed({ outcome: "db-unavailable" }),
        }),
      );
      expect(openBatchModal).not.toHaveBeenCalled();
    }),
  );

  it.effect("ends a link import with the failure its run ended with", () =>
    Effect.gen(function* () {
      yield* register({
        whenIndexed: cannotFail(
          "The test makes the note index fail",
          new Error("index failed"),
        ),
      });

      const outcome = yield* dispatch("zotlit/import-note", {
        item: "8",
        mode: "note",
      });

      expect(
        NoteLinkOutcome.$is("ImportNotes")(outcome) &&
          Exit.isFailure(outcome.exit),
      ).toBe(true);
      expect(openBatchModal).not.toHaveBeenCalled();
    }),
  );
});

describe("requests pushed over the Local Server", () => {
  it.effect("runs a pushed batch update with its scope and Profile", () =>
    Effect.gen(function* () {
      const registration = yield* register({
        updateManyRequests: Stream.make<[UpdateManyRequest]>({
          items: [5, 6],
          scope: "full",
          profileId: "Bk3Qn7XvT2Lp",
        }),
      });

      yield* registration.idle;

      expect(resolveProfile).toHaveBeenCalledExactlyOnceWith(PROFILE);
      expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
        objectContaining({ total: 2 }),
      );
      const [{ text }] = openBatchModal.mock.calls[0]!;
      expect(text.confirmIntro({ actionable: 2, notFound: 0 })).toBe(
        m.batch_update_confirm_intro({ count: 2 }),
      );
    }),
  );

  it.effect("runs a pushed batch import", () =>
    Effect.gen(function* () {
      const registration = yield* register({
        importNotesRequests: Stream.make<[ImportNotesRequest]>({
          items: [7, 8],
          mode: "note",
        }),
      });

      yield* registration.idle;

      expect(openBatchModal).toHaveBeenCalledExactlyOnceWith(
        objectContaining({
          total: 2,
          text: objectContaining({ title: m.batch_import_title() }),
        }),
      );
    }),
  );

  it.effect(
    "asks before a pushed import replaces an Imported Note, because the request comes from outside Obsidian",
    () =>
      Effect.gen(function* () {
        reads.NoteRefs.mockReturnValueOnce(
          Stream.make([
            {
              itemID: 7,
              note: {
                itemID: 7,
                libraryID: 1,
                groupID: null,
                parentItemID: 900,
                key: "NOTE2345",
                indexedKey: "NOTE2345",
                title: "Methods",
                dateModified: rowInstant("2024-02-03T08:30:00Z"),
              },
              trashed: false,
            },
          ]),
        );
        const confirm = vi.fn<NoteImportView["confirm"]>(() =>
          Effect.succeed(false),
        );
        const registration = yield* register({
          deps: {
            noteImportView: stubService<NoteImportView>("NoteImportView", {
              openBatchModal: (options) => openBatchModal(options),
              confirm,
            }),
          },
          importNotesRequests: Stream.make<[ImportNotesRequest]>({
            items: [7],
            mode: "note",
          }),
          importedNotes: [
            Object.assign(new TFile(), { path: "Imported/Methods.md" }),
          ],
        });

        yield* registration.idle;

        expect(
          confirm,
          "a pushed import must ask before it replaces an Imported Note",
        ).toHaveBeenCalledExactlyOnceWith(
          objectContaining({ destructive: true }),
        );
      }),
  );

  it.effect("starts no run for a request pushed after the Scope closes", () =>
    Effect.gen(function* () {
      const requests = yield* PubSub.unbounded<UpdateManyRequest>();
      const scope = yield* Scope.make();
      const registration = yield* register({
        updateManyRequests: Stream.fromPubSub(requests),
      }).pipe(Scope.provide(scope));
      const request: UpdateManyRequest = { items: [5], scope: "full" };
      const ran = yield* Deferred.make<void>();
      openBatchModal.mockImplementationOnce(() => {
        Deferred.doneUnsafe(ran, Effect.void);
      });
      yield* PubSub.publish(requests, request);
      yield* Deferred.await(ran);

      yield* Scope.close(scope, Exit.void);
      yield* PubSub.publish(requests, request);
      yield* registration.idle;

      expect(openBatchModal).toHaveBeenCalledOnce();
    }),
  );
});
