// @vitest-environment happy-dom
import { Context, Effect, Layer, Option } from "effect";
import type { App, Instruction, WorkspaceLeaf } from "obsidian";
import { Keymap, MarkdownView, Platform, TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeItem } from "@zotlit/db/item-fixture";
import type { InteractiveCreationPorts } from "@zotlit/notes/desktop/note-feature/creation-view.ts";
import { NoteFeature } from "@zotlit/notes/desktop/note-feature/service.ts";
import { DEFAULT_LITERATURE_NOTE_PROFILE } from "@zotlit/notes/obsidian/profile/settings.ts";
import {
  keymapApp,
  pressTop,
} from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import {
  layerWorkspaceFrom,
  OpenLinkFailed,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import type { CapturedLogRecord } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { forwardLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { layerLiteratureNoteNavigation } from "@zotlit/query-views/desktop/query-view/note-ports.ts";
import { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";
import {
  inProcessReadsService,
  memoryOpener,
  seedWorksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { QuickSwitchModal } from "./modal.ts";
import type { QuickSwitchDeps } from "./register.ts";

import { makeLibraryHost } from "#__fixtures__/library.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { libraryItemCommand } from "#obsidian/library/item-actions.ts";

beforeEach(() => {
  vi.clearAllMocks();
});
let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
});

const PAPER = "PAPER234";

function file(path: string): TFile {
  return Object.assign(new TFile(), { path });
}

const fullItem = (indexedKey: string) =>
  makeItem(
    {
      itemType: "journalArticle",
      key: indexedKey,
      title: "Paper",
    },
    { key: indexedKey, indexedKey },
  );

function searchHit(indexedKey: string): SearchHit {
  return {
    item: fullItem(indexedKey),
    matches: [],
    fieldMatches: [],
    library: null,
    cited: false,
  };
}

function profileSettings(profiles: { id: ProfileId; label: string }[] = []): {
  "note.default-profile": typeof DEFAULT_LITERATURE_NOTE_PROFILE;
  profiles: typeof profiles;
} {
  return {
    "note.default-profile": DEFAULT_LITERATURE_NOTE_PROFILE,
    profiles: profiles,
  };
}

function onPlatform(isMacOS: boolean): void {
  vi.spyOn(Platform, "isMacOS", "get").mockReturnValue(isMacOS);
}

const searchDeps = (app: App = stubService<App>("App", {})) => ({
  app,
  lookup: stubService<QuickSwitchDeps["lookup"]>("ItemLookup", {
    openSession: vi.fn(),
  }),
  settings: stubService<QuickSwitchDeps["settings"]>("PluginSettings", {
    current: Effect.succeed(defaults),
  }),
  bridge: stubService<QuickSwitchDeps["bridge"]>("EffectBridge", {
    runSync: Effect.runSync,
  }),
  opens: Option.none(),
});

function makeModal(app?: App): QuickSwitchModal {
  return new QuickSwitchModal(
    stubService<QuickSwitchDeps>("QuickSwitchDeps", {
      ...searchDeps(app),
      navigation: {
        open: vi.fn(),
        openItem: vi.fn(),
        create: Option.some(vi.fn()),
      },
    }),
  );
}

function openOnKeymap(modal: (app: App) => QuickSwitchModal) {
  const app = keymapApp();
  const opened = modal(stubService<App>("App", app));
  app.keymap.pushScope(opened.scope);
  return {
    modal: opened,
    pressEnter: (init: KeyboardEventInit) =>
      pressTop(app, { key: "Enter", ...init }, document.body),
  };
}

function captureInstructions(isMacOS: boolean): string[] {
  onPlatform(isMacOS);
  let captured: Instruction[] = [];
  vi.spyOn(QuickSwitchModal.prototype, "setInstructions").mockImplementation(
    (instructions: Instruction[]) => {
      captured = instructions;
    },
  );
  makeModal();
  return captured.map((i) => `${i.command} ${i.purpose}`);
}

describe("QuickSwitchModal keymap", () => {
  it.each([
    ["Mod", { metaKey: true }],
    ["Shift", { shiftKey: true }],
    ["Mod+Shift", { metaKey: true, shiftKey: true }],
    ["Alt", { altKey: true }],
  ])("chooses the highlighted result on %s+Enter", (_chord, init) => {
    onPlatform(true);
    const { modal, pressEnter } = openOnKeymap(makeModal);
    const select = vi
      .spyOn(modal, "selectActiveSuggestion")
      .mockImplementation(() => {});

    const evt = pressEnter(init);

    expect(select).toHaveBeenCalledExactlyOnceWith(evt);
    expect(evt.defaultPrevented).toBe(true);
  });

  it("leaves Mod+Alt+Enter to the keys beneath it", () => {
    onPlatform(true);
    const { modal, pressEnter } = openOnKeymap(makeModal);
    const select = vi
      .spyOn(modal, "selectActiveSuggestion")
      .mockImplementation(() => {});

    const evt = pressEnter({ metaKey: true, altKey: true });

    expect(select).not.toHaveBeenCalled();
    expect(evt.defaultPrevented).toBe(false);
  });
});

describe("QuickSwitchModal instructions", () => {
  it("lists each chord with the macOS glyphs", () => {
    expect(captureInstructions(true)).toEqual([
      `↑↓ ${m.instruction_navigate()}`,
      `↵ ${m.instruction_open_lit_note()}`,
      `⌘↵ ${m.instruction_new_pane()}`,
      `⇧↵ ${m.instruction_open_pdf()}`,
      `⌥↵ ${m.instruction_show_in_library()}`,
      `esc ${m.instruction_dismiss()}`,
    ]);
  });

  it("names the modifiers off macOS", () => {
    expect(captureInstructions(false)).toEqual(
      expect.arrayContaining([
        `Ctrl↵ ${m.instruction_new_pane()}`,
        `Shift↵ ${m.instruction_open_pdf()}`,
        `Alt↵ to show in library`,
      ]),
    );
  });
});

const PDF_KEY = "PDFA2345";
const NO_PDF = "NPDF2345";

const NOTE = file("Papers/Paper.md");

const reachedOn = (reached: { resolve: () => void }) =>
  Effect.sync(() => reached.resolve());

async function disklessLibraryEnv(
  options: {
    creates?: boolean;
    notes?: Record<string, TFile[]>;
    openItem?: QuickSwitchDeps["navigation"]["openItem"];
  } = {},
) {
  const reached = Promise.withResolvers<void>();
  const reads = cleanup.use(
    inProcessReadsService(
      memoryOpener(() =>
        seedWorksSql(
          [
            { itemID: 1, key: PAPER, citationKey: "doe2020" },
            { itemID: 2, key: NO_PDF, citationKey: "roe2021" },
          ],
          [
            {
              key: PDF_KEY,
              path: "storage:paper.pdf",
              itemID: 20,
              parentItemID: 1,
              linkMode: 0,
            },
          ],
        ),
      ).open,
    ),
  );
  const notifier = testNotifier();
  const shown: string[] = [];
  const host = cleanup.use(
    await makeLibraryHost({
      services: Layer.mergeAll(
        Layer.succeed(
          Notifier,
          Notifier.of({
            ...notifier.service,
            show: (message, options) =>
              notifier.service
                .show(message, options)
                .pipe(Effect.tap(reachedOn(reached))),
          }),
        ),
        Layer.succeed(VaultDiskOption, Option.none()),
        Layer.mock(ZoteroReads, {
          reads: reads.reads,
          snapshot: Effect.succeed(reads.reads),
        }),
        Layer.mock(NoteIndex, {
          whenIndexed: Effect.void,
          getNotesByItemKey: (key) =>
            Effect.succeed(options.notes?.[key] ?? []),
        }),
        Layer.mock(ShowInLibrary, {
          show: (key) =>
            Effect.sync(() => {
              shown.push(key);
            }).pipe(Effect.andThen(reachedOn(reached))),
        }),
      ),
    }),
  );
  cleanup.defer(host.registry.mount(libraryItemCommand));
  const opened: unknown[] = [];
  const openItem = vi.fn<QuickSwitchDeps["navigation"]["openItem"]>(
    options.openItem ?? (() => reachedOn(reached)),
  );
  const open = vi.fn<QuickSwitchDeps["navigation"]["open"]>(() =>
    reachedOn(reached),
  );
  const { modal, pressEnter } = openOnKeymap(
    (app) =>
      new QuickSwitchModal(
        stubService<QuickSwitchDeps>("QuickSwitchDeps", {
          ...searchDeps(app),
          registry: host.registry,
          navigation: {
            open,
            openItem,
            create:
              (options.creates ?? true) ? Option.some(vi.fn()) : Option.none(),
          },
          opener: {
            open: (target, pane) =>
              Effect.sync(() => {
                opened.push({ target, pane });
                reached.resolve();
                return { kind: "reader" as const };
              }),
          },
        }),
      ),
  );
  vi.spyOn(modal, "selectActiveSuggestion").mockImplementation((evt) =>
    modal.onChooseSuggestion(searchHit(PAPER), evt),
  );
  return {
    modal,
    pressEnter,
    reached: reached.promise,
    opened,
    open,
    openItem,
    shown,
    notifier,
  };
}

describe("QuickSwitchModal PDF chord", () => {
  it("opens the Item's PDF instead of its note on Shift+Enter", async () => {
    onPlatform(true);
    const env = await disklessLibraryEnv();

    env.pressEnter({ shiftKey: true });
    await env.reached;

    expect(env.opened).toEqual([
      { target: { kind: "attachment", attachmentKey: PDF_KEY }, pane: false },
    ]);
    expect(env.openItem).not.toHaveBeenCalled();
  });

  it("honors Mod+Shift+Enter's new-pane request", async () => {
    onPlatform(true);
    const env = await disklessLibraryEnv();
    using _mod = vi.spyOn(Keymap, "isModEvent").mockReturnValue(true);

    env.pressEnter({ shiftKey: true, metaKey: true });
    await env.reached;

    expect(env.opened).toEqual([
      { target: { kind: "attachment", attachmentKey: PDF_KEY }, pane: true },
    ]);
  });

  it("tells the user that a paper has no PDF", async () => {
    onPlatform(true);
    const env = await disklessLibraryEnv();

    env.modal.onChooseSuggestion(
      searchHit(NO_PDF),
      new KeyboardEvent("keydown", { shiftKey: true }),
    );
    await env.reached;

    expect(env.opened).toEqual([]);
    expect(env.notifier.notices.map(({ messages }) => messages)).toEqual([
      [m.notice_no_pdf_attachment()],
    ]);
  });
});

describe("QuickSwitchModal Show in Library chord", () => {
  it("opens the Library View on the Item at Alt+Enter, and nothing else", async () => {
    onPlatform(true);
    const env = await disklessLibraryEnv();

    env.pressEnter({ altKey: true });
    await env.reached;

    expect(env.shown).toEqual([PAPER]);
    expect(env.openItem).not.toHaveBeenCalled();
    expect(env.opened).toEqual([]);
  });
});

describe("QuickSwitchModal on a host that cannot create notes", () => {
  it("opens the Literature Note that it found for the paper", async () => {
    onPlatform(false);
    const env = await disklessLibraryEnv({
      creates: false,
      notes: { [PAPER]: [NOTE] },
    });

    env.modal.onChooseSuggestion(searchHit(PAPER), new MouseEvent("click"));
    await env.reached;

    expect(env.open).toHaveBeenCalledExactlyOnceWith(NOTE, false);
    expect(env.openItem).not.toHaveBeenCalled();
    expect(env.shown).toEqual([]);
  });

  it("shows a paper with no Literature Note in the Library View", async () => {
    onPlatform(false);
    const env = await disklessLibraryEnv({ creates: false });

    env.modal.onChooseSuggestion(searchHit(PAPER), new MouseEvent("click"));
    await env.reached;

    expect(env.shown).toEqual([PAPER]);
    expect(env.open).not.toHaveBeenCalled();
    expect(env.openItem).not.toHaveBeenCalled();
    expect(env.notifier.notices).toEqual([]);
  });

  it("says that Enter opens the note or shows the paper in the library", async () => {
    onPlatform(false);
    let captured: Instruction[] = [];
    vi.spyOn(QuickSwitchModal.prototype, "setInstructions").mockImplementation(
      (instructions: Instruction[]) => {
        captured = instructions;
      },
    );
    await disklessLibraryEnv({ creates: false });
    expect(captured.find(({ command }) => command === "↵")?.purpose).toBe(
      m.instruction_open_note_or_show_in_library(),
    );
  });
});

describe("QuickSwitchModal with a failed open", () => {
  it("logs the failure as a Library View row logs a failed action", async () => {
    onPlatform(true);
    const warned = Promise.withResolvers<CapturedLogRecord>();
    using _logs = forwardLogRecords((record) => {
      if (
        record.level === "warning" &&
        record.rawMessage === "The Library View could not run an Item action"
      )
        warned.resolve(record);
    });
    const env = await disklessLibraryEnv({
      openItem: () =>
        Effect.fail(
          OpenLinkFailed.make({
            linktext: NOTE.path,
            message: "No leaf",
            cause: new Error("No leaf"),
          }),
        ),
    });

    env.pressEnter({});
    const warning = await warned.promise;

    expect(warning.category).toContain("library-view");
    expect(env.openItem).toHaveBeenCalledExactlyOnceWith(PAPER, false);
  });
});

describe("QuickSwitchModal Profile creation", () => {
  async function creationDeps(existing?: TFile) {
    onPlatform(true);
    const books = "Bk3Qn7XvT2Lp" as ProfileId;
    const create = vi.fn(() =>
      Effect.succeed({
        outcome: "created" as const,
        file: file("Books/Paper.md"),
      }),
    );
    const planCreations = vi.fn<NoteFeature["Service"]["planCreations"]>(
      (keys) =>
        Effect.succeed(
          new Map(
            keys.map((key) => [
              key,
              {
                item: fullItem(key),
                selection: {
                  selector: books,
                  source: "match" as const,
                  shouldAsk: false,
                  reason: "Fixture match",
                },
                previews: [
                  {
                    selector: books,
                    label: "Books",
                    folder: "Books",
                    citationStyle: null,
                    document: undefined,
                    path: "Books/Paper.md",
                    create,
                  },
                ],
              },
            ]),
          ),
        ),
    );
    const itemReads: string[] = [];
    const itemReader = stubService<ZoteroReadsApi>("ZoteroReadsApi", {
      ItemsByIndexedKeys: ({ indexedKeys }) => {
        itemReads.push(...indexedKeys);
        return Effect.succeed(
          new Map(indexedKeys.map((key) => [key, fullItem(key)])),
        ) as never;
      },
    });
    const reached = Promise.withResolvers<void>();
    const openLinkText = vi.fn(async () => {
      reached.resolve();
    });
    const getLeavesOfType = vi.fn((): WorkspaceLeaf[] => []);
    const revealLeaf = vi.fn(async () => {});
    const setActiveLeaf = vi.fn(() => {
      reached.resolve();
    });
    // tsrs 7.1.0-rc.3 reports a setActiveLeaf key in a Workspace object literal as deprecated, a false positive, so Object.assign adds it.
    const appWorkspace = Object.assign(
      stubService<App["workspace"]>("Workspace", {
        openLinkText,
        getLeavesOfType,
        revealLeaf,
      }),
      { setActiveLeaf },
    );
    const app = stubService<App>("App", {
      metadataCache: stubService<App["metadataCache"]>("MetadataCache", {
        getFileCache: () => ({
          frontmatter: { "zotlit-profile": `Books (${books})` },
        }),
      }),
      workspace: appWorkspace,
    });
    const workspace = layerWorkspaceFrom(
      Object.assign(new MemoryWorkspace(), app.workspace),
    );
    const host = cleanup.use(
      await makeLibraryHost({
        services: Layer.mergeAll(
          workspace,
          testNotifier().layer,
          Layer.mock(NoteIndex, {
            whenIndexed: Effect.void,
            getNotesByItemKey: () => Effect.succeed(existing ? [existing] : []),
          }),
          Layer.mock(NoteFeature, { planCreations }),
          Layer.mock(ZoteroReads, {
            reads: itemReader,
            snapshot: Effect.succeed(itemReader),
          }),
          Layer.mock(ZoteroPref, {
            current: Effect.succeed(
              stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
                dataDir: "",
              }),
            ),
          }),
        ),
      }),
    );
    cleanup.defer(host.registry.mount(libraryItemCommand));
    const creation: InteractiveCreationPorts = {
      app,
      createProfile: vi.fn(),
      importProfile: vi.fn(),
    };
    const navigation = Effect.runSync(
      Layer.build(
        layerLiteratureNoteNavigation(creation).pipe(Layer.provide(workspace)),
      ).pipe(
        Effect.map((context) => Context.get(context, LiteratureNoteNavigation)),
        Effect.scoped,
      ),
    );
    const deps = stubService<QuickSwitchDeps>("QuickSwitchDeps", {
      ...searchDeps(app),
      registry: host.registry,
      navigation,
      settings: stubService<QuickSwitchDeps["settings"]>("PluginSettings", {
        current: Effect.succeed({
          ...defaults,
          ...profileSettings([{ id: books, label: "Books" }]),
        }),
      }),
    });
    return {
      deps,
      reached: reached.promise,
      itemReads,
      planCreations,
      openLinkText,
      getLeavesOfType,
      revealLeaf,
      setActiveLeaf,
      modal: new QuickSwitchModal(deps),
    };
  }

  it("opens an existing stamped note without a picker or a Profile change", async () => {
    const { modal, reached, planCreations, openLinkText, itemReads } =
      await creationDeps(file("Books/Existing.md"));
    modal.onChooseSuggestion(
      searchHit("PAPER234"),
      new KeyboardEvent("keydown"),
    );
    await reached;
    expect(openLinkText).toHaveBeenCalledWith("Books/Existing.md", "", false, {
      active: true,
    });
    expect(planCreations).not.toHaveBeenCalled();
    expect(itemReads).toEqual([]);
  });

  async function chooseOpenNote(newPane: boolean) {
    const openFile = file("Books/Existing.md");
    const {
      modal,
      deps,
      reached,
      planCreations,
      openLinkText,
      getLeavesOfType,
      revealLeaf,
      setActiveLeaf,
    } = await creationDeps(openFile);
    const view = Object.assign(
      new MarkdownView(
        stubService<WorkspaceLeaf>("WorkspaceLeaf", {
          updateHeader: vi.fn(),
        }),
      ),
      { file: openFile },
    );
    const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
      updateHeader: vi.fn(),
      getViewState: () => ({
        type: "markdown",
        state: { file: openFile.path },
      }),
    });
    Object.defineProperty(leaf, "view", { value: view });
    getLeavesOfType.mockReturnValue([leaf]);
    using _mod = vi.spyOn(Keymap, "isModEvent").mockReturnValue(newPane);

    modal.onChooseSuggestion(
      searchHit("PAPER234"),
      new KeyboardEvent("keydown"),
    );
    await reached;
    return {
      file: openFile,
      leaf,
      deps,
      planCreations,
      openLinkText,
      revealLeaf,
      setActiveLeaf,
    };
  }

  it("reveals the resolved note's open leaf without the new-pane modifier", async () => {
    const { leaf, revealLeaf, setActiveLeaf, planCreations, openLinkText } =
      await chooseOpenNote(false);
    expect(revealLeaf).toHaveBeenCalledExactlyOnceWith(leaf);
    expect(setActiveLeaf).toHaveBeenCalledWith(leaf, {
      focus: true,
    });
    expect(openLinkText).not.toHaveBeenCalled();
    expect(planCreations).not.toHaveBeenCalled();
  });

  it("opens the already-open resolved note in a new pane with the new-pane modifier", async () => {
    const { file, revealLeaf, planCreations, openLinkText } =
      await chooseOpenNote(true);
    expect(openLinkText).toHaveBeenCalledWith(file.path, "", true, {
      active: true,
    });
    expect(revealLeaf).not.toHaveBeenCalled();
    expect(planCreations).not.toHaveBeenCalled();
  });

  it("stops a pending Profile plan when the plugin registry closes", async () => {
    const { modal, deps, planCreations, openLinkText } = await creationDeps();
    const entered = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    planCreations.mockImplementation(() =>
      Effect.promise((signal) => {
        signal.addEventListener("abort", () => interrupted.resolve(), {
          once: true,
        });
        entered.resolve();
        return new Promise(() => {});
      }),
    );
    modal.onChooseSuggestion(
      searchHit("PAPER234"),
      new KeyboardEvent("keydown"),
    );
    await entered.promise;
    deps.registry.dispose();
    await interrupted.promise;
    expect(openLinkText).not.toHaveBeenCalled();
  });

  it("reads the Item of the picked row, opens the created note and preserves a request for a new pane", async () => {
    const { modal, reached, planCreations, openLinkText, itemReads } =
      await creationDeps();
    using _mod = vi.spyOn(Keymap, "isModEvent").mockReturnValue(true);
    modal.onChooseSuggestion(
      searchHit("PAPER234"),
      new KeyboardEvent("keydown", { metaKey: true }),
    );
    await reached;
    expect(itemReads).toEqual(["PAPER234"]);
    expect(planCreations).toHaveBeenCalledOnce();
    expect(openLinkText).toHaveBeenCalledWith("Books/Paper.md", "", true, {
      active: true,
    });
  });
});
