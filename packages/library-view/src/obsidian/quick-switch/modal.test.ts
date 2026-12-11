// @vitest-environment happy-dom
import { Context, Effect, Layer, Option } from "effect";
import type { App, Instruction, Modifier, WorkspaceLeaf } from "obsidian";
import { Keymap, MarkdownView, Platform, TFile } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeItem } from "@zotlit/db/item-fixture";
import type { InteractiveCreationPorts } from "@zotlit/notes/desktop/note-feature/creation-view.ts";
import { NoteFeature } from "@zotlit/notes/desktop/note-feature/service.ts";
import { DEFAULT_LITERATURE_NOTE_PROFILE } from "@zotlit/notes/obsidian/profile/settings.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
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
});

function makeModal(): QuickSwitchModal {
  return new QuickSwitchModal(
    stubService<QuickSwitchDeps>("QuickSwitchDeps", {
      ...searchDeps(),
      navigation: { openItem: vi.fn(), create: Option.some(vi.fn()) },
    }),
  );
}

function findHandler(
  modal: QuickSwitchModal,
  modifier: Modifier,
): ((evt: KeyboardEvent) => boolean | void) | undefined {
  return modal.scope.handlers?.find(
    (h) => h.key === "Enter" && h.modifiers?.includes(modifier),
  )?.func;
}

function findExactHandler(
  modal: QuickSwitchModal,
  modifiers: Modifier[],
): ((evt: KeyboardEvent) => boolean | void) | undefined {
  return modal.scope.handlers?.find(
    (h) =>
      h.key === "Enter" &&
      h.modifiers?.length === modifiers.length &&
      modifiers.every((mod) => h.modifiers?.includes(mod)),
  )?.func;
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
  it("selects the highlighted suggestion when Mod+Enter fires", () => {
    onPlatform(true);
    const modal = makeModal();
    const select = vi
      .spyOn(modal, "selectActiveSuggestion")
      .mockImplementation(() => {});
    const evt = new KeyboardEvent("keydown", { metaKey: true });

    const result = findHandler(modal, "Mod")?.(evt);

    expect(select).toHaveBeenCalledWith(evt);
    expect(result).toBe(false);
  });

  it("registers a Shift+Enter handler for the PDF chord", () => {
    onPlatform(true);
    expect(findExactHandler(makeModal(), ["Shift"])).toBeDefined();
  });

  it("registers a Mod+Shift+Enter handler for the PDF-in-new-pane chord", () => {
    onPlatform(true);
    expect(findExactHandler(makeModal(), ["Mod", "Shift"])).toBeDefined();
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

/**
 * A host whose vault has no folder on disk, as on Mobile: Open PDF gives the
 * Item's first PDF to the host's opener.
 */
async function libraryEnv(
  options: {
    creates?: boolean;
    notes?: Record<string, TFile[]>;
  } = {},
) {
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
        notifier.layer,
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
            }),
        }),
      ),
    }),
  );
  const opened: unknown[] = [];
  const openItem = vi.fn<QuickSwitchDeps["navigation"]["openItem"]>(
    () => Effect.void,
  );
  const deps = stubService<QuickSwitchDeps>("QuickSwitchDeps", {
    ...searchDeps(),
    registry: host.registry,
    navigation: {
      openItem,
      create: (options.creates ?? true) ? Option.some(vi.fn()) : Option.none(),
    },
    opener: {
      open: (target, pane) =>
        Effect.sync(() => {
          opened.push({ target, pane });
          return { kind: "reader" as const };
        }),
    },
  });
  return {
    modal: new QuickSwitchModal(deps),
    opened,
    openItem,
    shown,
    notifier,
  };
}

describe("QuickSwitchModal PDF chord", () => {
  it("opens the Item's PDF instead of its note on Shift+Enter", async () => {
    onPlatform(true);
    const env = await libraryEnv();

    await env.modal.onChooseSuggestion(
      searchHit(PAPER),
      new KeyboardEvent("keydown", { shiftKey: true }),
    );

    expect(env.opened).toEqual([
      { target: { kind: "attachment", attachmentKey: PDF_KEY }, pane: false },
    ]);
    expect(env.openItem).not.toHaveBeenCalled();
  });

  it("honors Mod+Shift+Enter's new-pane request", async () => {
    onPlatform(true);
    const env = await libraryEnv();
    using _mod = vi.spyOn(Keymap, "isModEvent").mockReturnValue(true);

    await env.modal.onChooseSuggestion(
      searchHit(PAPER),
      new KeyboardEvent("keydown", { shiftKey: true, metaKey: true }),
    );

    expect(env.opened).toEqual([
      { target: { kind: "attachment", attachmentKey: PDF_KEY }, pane: true },
    ]);
  });

  it("tells the user that a paper has no PDF", async () => {
    onPlatform(true);
    const env = await libraryEnv();

    await env.modal.onChooseSuggestion(
      searchHit(NO_PDF),
      new KeyboardEvent("keydown", { shiftKey: true }),
    );

    expect(env.opened).toEqual([]);
    expect(env.notifier.notices.map(({ messages }) => messages)).toEqual([
      [m.notice_no_pdf_attachment()],
    ]);
  });
});

describe("QuickSwitchModal Show in Library chord", () => {
  it("opens the Library View on the Item at Alt+Enter, and nothing else", async () => {
    onPlatform(true);
    const env = await libraryEnv();
    const select = vi
      .spyOn(env.modal, "selectActiveSuggestion")
      .mockImplementation(() => {});
    const evt = new KeyboardEvent("keydown", { altKey: true });
    expect(findExactHandler(env.modal, ["Alt"])?.(evt)).toBe(false);
    expect(select).toHaveBeenCalledWith(evt);

    await env.modal.onChooseSuggestion(searchHit(PAPER), evt);

    expect(env.shown).toEqual([PAPER]);
    expect(env.openItem).not.toHaveBeenCalled();
    expect(env.opened).toEqual([]);
  });
});

describe("QuickSwitchModal on a host that cannot create notes", () => {
  it("opens the Literature Note of a paper that has one", async () => {
    onPlatform(false);
    const env = await libraryEnv({
      creates: false,
      notes: { [PAPER]: [file("Papers/Paper.md")] },
    });

    await env.modal.onChooseSuggestion(
      searchHit(PAPER),
      new MouseEvent("click"),
    );

    expect(env.openItem).toHaveBeenCalledExactlyOnceWith(PAPER, false);
    expect(env.shown).toEqual([]);
  });

  it("shows a paper with no Literature Note in the Library View", async () => {
    onPlatform(false);
    const env = await libraryEnv({ creates: false });

    await env.modal.onChooseSuggestion(
      searchHit(PAPER),
      new MouseEvent("click"),
    );

    expect(env.shown).toEqual([PAPER]);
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
    await libraryEnv({ creates: false });
    expect(captured.find(({ command }) => command === "↵")?.purpose).toBe(
      m.instruction_open_note_or_show_in_library(),
    );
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
    const openLinkText = vi.fn(async () => {});
    const getLeavesOfType = vi.fn((): WorkspaceLeaf[] => []);
    const revealLeaf = vi.fn(async () => {});
    const setActiveLeaf = vi.fn();
    const app = stubService<App>("App", {
      metadataCache: stubService<App["metadataCache"]>("MetadataCache", {
        getFileCache: () => ({
          frontmatter: { "zotlit-profile": `Books (${books})` },
        }),
      }),
      workspace: stubService<App["workspace"]>("Workspace", {
        openLinkText,
        getLeavesOfType,
        revealLeaf,
        setActiveLeaf,
      }),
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
    const { modal, planCreations, openLinkText, itemReads } =
      await creationDeps(file("Books/Existing.md"));
    await modal.onChooseSuggestion(
      searchHit("PAPER234"),
      new KeyboardEvent("keydown"),
    );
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

    await modal.onChooseSuggestion(
      searchHit("PAPER234"),
      new KeyboardEvent("keydown"),
    );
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
    let interrupted = false;
    planCreations.mockImplementation(() =>
      Effect.promise((signal) => {
        signal.addEventListener(
          "abort",
          () => {
            interrupted = true;
          },
          { once: true },
        );
        entered.resolve();
        return new Promise(() => {});
      }),
    );
    const opening = modal.onChooseSuggestion(
      searchHit("PAPER234"),
      new KeyboardEvent("keydown"),
    );
    await entered.promise;
    deps.registry.dispose();
    await opening;
    expect(interrupted).toBe(true);
    expect(openLinkText).not.toHaveBeenCalled();
  });

  it("reads the Item of the picked row, opens the created note and preserves a request for a new pane", async () => {
    const { modal, planCreations, openLinkText, itemReads } =
      await creationDeps();
    using _mod = vi.spyOn(Keymap, "isModEvent").mockReturnValue(true);
    await modal.onChooseSuggestion(
      searchHit("PAPER234"),
      new KeyboardEvent("keydown", { metaKey: true }),
    );
    expect(itemReads).toEqual(["PAPER234"]);
    expect(planCreations).toHaveBeenCalledOnce();
    expect(openLinkText).toHaveBeenCalledWith("Books/Paper.md", "", true, {
      active: true,
    });
  });
});
