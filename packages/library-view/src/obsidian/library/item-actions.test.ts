// @vitest-environment happy-dom
import { it as effectIt } from "@effect/vitest";
import { Cause, Deferred, Effect, Layer, DateTime, Option } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type {
  App,
  Editor,
  MarkdownFileInfo,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import { MarkdownView } from "obsidian";
import { TFile } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { stateEditor } from "@zotlit/annotations/__fixtures__/annot-view/editor.ts";
import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import {
  inProcessReadsService,
  memoryOpener,
  seedWorksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { CitationLookupAnswer } from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import type { CitationTarget, ItemActionsDeps } from "./item-actions.ts";
import { libraryItemCommand, itemActions } from "./item-actions.ts";

import { makeLibraryHost } from "#__fixtures__/library.ts";
import { whenAtom } from "#__fixtures__/welcome.ts";

const KEY = "ABCD2345";
const NO_PDF_KEY = "NPDF2345";

let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
});

interface Tab {
  leaf: WorkspaceLeaf;
  text: () => string;
}

function workspaceFixture() {
  const open: WorkspaceLeaf[] = [];
  let active: WorkspaceLeaf | null = null;
  let recentEditor: WorkspaceLeaf | null = null;
  let activeFile: string | null = null;
  const lastOpen: string[] = [];
  const fileOpen = (leaf: WorkspaceLeaf) => {
    const path = (leaf.view as Partial<MarkdownView>).file?.path;
    if (!path || path === activeFile) return;
    if (activeFile)
      lastOpen.splice(
        0,
        lastOpen.length,
        activeFile,
        ...lastOpen.filter((held) => held !== activeFile && held !== path),
      );
    activeFile = path;
  };
  const workspace = stubService<Workspace>("Workspace", {
    getActiveFile: () => {
      if (activeFile === null) return null;
      const file = new TFile();
      file.path = activeFile;
      return file;
    },
    getLastOpenFiles: () => [...lastOpen],
    getLeavesOfType: (type) =>
      open.filter(({ view }) => view.getViewType() === type),
    get activeEditor() {
      return active?.view instanceof MarkdownView ? active.view : null;
    },
    getMostRecentLeaf: () => recentEditor ?? active,
    iterateAllLeaves: (callback: (leaf: WorkspaceLeaf) => unknown) =>
      open.some((leaf) => callback(leaf)),
    on: () => ({}),
    offref: () => {},
  });
  const activate = (tab: Tab) => {
    active = tab.leaf;
    fileOpen(tab.leaf);
  };
  const show = (tab: Tab, view: WorkspaceLeaf["view"]) => {
    Object.assign(tab.leaf, { view });
    if (active === tab.leaf) fileOpen(tab.leaf);
  };
  const note = (path: string, mode: "source" | "preview" = "source"): Tab => {
    const cm = stateEditor({ doc: "LEFT RIGHT" });
    const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {});
    const file = new TFile();
    file.path = path;
    const view = Object.assign(new MarkdownView(leaf), {
      file,
      editor: stubService<Editor>("Editor", { cm }),
      getMode: () => mode,
      getViewType: () => "markdown",
    });
    leaf.view = view;
    Object.assign(view, { leaf });
    open.push(leaf);
    return { leaf, text: () => cm.state.doc.toString() };
  };
  const library: Tab = {
    leaf: stubService<WorkspaceLeaf>("WorkspaceLeaf", {
      view: stubService<WorkspaceLeaf["view"] & { file: null }>("View", {
        file: null,
        getViewType: () => "zotlit-library",
      }),
    }),
    text: () => "",
  };
  open.push(library.leaf);
  const close = (tab: Tab) => {
    open.splice(open.indexOf(tab.leaf), 1);
  };
  const remember = (tab: Tab) => {
    recentEditor = tab.leaf;
  };
  return { workspace, activate, show, note, library, close, remember };
}

async function setup(
  before: (fixture: ReturnType<typeof workspaceFixture>) => void = () => {},
  renderCitation: ItemActionsDeps["citationTemplate"]["renderCitation"] = (
    cites,
  ) => cites.map(({ citationKey }) => `[@${citationKey}]`).join(""),
  opens: ItemActionsDeps["opens"] = Option.none(),
) {
  const fixture = workspaceFixture();
  before(fixture);
  const app = stubService<App>("App", { workspace: fixture.workspace });
  const record = vi.fn();
  const opened: unknown[] = [];
  const notifier = testNotifier();
  const reads = cleanup.use(
    inProcessReadsService(
      memoryOpener(() =>
        seedWorksSql(
          [
            { itemID: 1, key: KEY, citationKey: "vaswani2017" },
            { itemID: 2, key: NO_PDF_KEY, citationKey: "doe2020" },
          ],
          [
            { key: "SNAP2345", path: "storage:page.html" },
            { key: "PDFA2345", path: "storage:vaswani.pdf" },
          ].map((attachment, index) => ({
            ...attachment,
            itemID: 20 + index,
            parentItemID: 1,
            linkMode: 0,
          })),
        ),
      ).open,
    ),
  );
  const lookup = new CitationLookupAnswer({
    revision: "test",
    citekeys: new Map([
      [
        "vaswani2017",
        {
          kind: "unique",
          item: {
            itemID: 1,
            libraryID: 1,
            key: KEY,
            indexedKey: KEY,
          },
        },
      ],
    ]),
    indexedKeys: new Map([[KEY, "vaswani2017"]]),
    annotationKeys: new Map(),
  });

  const host = cleanup.use(
    await makeLibraryHost({
      sources: { workspace: fixture.workspace },
      services: Layer.mergeAll(
        notifier.layer,
        Layer.succeed(VaultDiskOption, Option.none()),
        Layer.mock(ZoteroReads, {
          reads: reads.reads,
          snapshot: Effect.succeed(reads.reads),
        }),
        Layer.mock(CitationLookup, {
          current: Effect.succeed({
            status: "fresh" as const,
            revision: "test",
            stopped: false,
          }),
          read: () => Effect.succeed(lookup),
        }),
        Layer.mock(UseLedger, {
          record: (key, kind) =>
            Effect.sync(() => {
              record(key, kind);
              return { kind, instant: DateTime.makeUnsafe("2025-01-01") };
            }),
        }),
      ),
    }),
  );
  cleanup.defer(host.registry.mount(libraryItemCommand));
  const raw = itemActions(
    stubService<ItemActionsDeps>("ItemActionsDeps", {
      app,
      registry: host.registry,
      opens,
      citationTemplate: { renderCitation },
      opener: {
        open: (target, pane) =>
          Effect.sync(() => {
            opened.push({ target, pane });
            return { kind: "failed" };
          }),
      },
    }),
  );
  const settle =
    <A extends unknown[]>(gesture: (...args: A) => void) =>
    async (...args: A) => {
      gesture(...args);
      await idle(host.registry);
    };
  const actions = {
    insertCitation: settle((key: string, target?: CitationTarget) =>
      raw.insertCitation(key, target),
    ),
    copyCitationKey: settle((key: string) => raw.copyCitationKey(key)),
    openPdf: settle((key: string) => raw.openPdf(key, false)),
  };
  return { ...fixture, raw, actions, opened, record, notifier, host };
}

const idle = (registry: ViewRegistryHandle) =>
  Effect.runPromise(
    whenAtom(registry, libraryItemCommand, (run) => !run.waiting),
  );

it("inserts a row's citation into the note active last before the Library View, and into the one before once that closes", async () => {
  const env = await setup();
  const first = env.note("First.md");
  const second = env.note("Second.md");
  env.activate(first);
  env.activate(second);
  env.activate(env.library);

  await env.actions.insertCitation(KEY);
  expect(second.text()).toBe("[@vaswani2017]LEFT RIGHT");
  expect(first.text()).toBe("LEFT RIGHT");
  expect(env.record).toHaveBeenCalledExactlyOnceWith(KEY, "cited");

  env.close(second);
  await env.actions.insertCitation(KEY);
  expect(first.text()).toBe("[@vaswani2017]LEFT RIGHT");
  expect(env.record).toHaveBeenCalledTimes(2);
});

it("prefers the most recent editing tab when there is no active editor", async () => {
  const env = await setup();
  const recent = env.note("Recent.md");
  const activeFile = env.note("Active file.md");
  env.activate(activeFile);
  env.activate(env.library);
  env.remember(recent);

  await env.actions.insertCitation(KEY);
  expect(recent.text()).toBe("[@vaswani2017]LEFT RIGHT");
  expect(activeFile.text()).toBe("LEFT RIGHT");
});

it("inserts into the note that was active last before the plugin loaded", async () => {
  let draft!: Tab;
  const env = await setup((fixture) => {
    const other = fixture.note("Other.md");
    draft = fixture.note("Draft.md");
    fixture.activate(other);
    fixture.activate(draft);
    fixture.activate(fixture.library);
  });

  await env.actions.insertCitation(KEY);
  expect(draft.text()).toBe("[@vaswani2017]LEFT RIGHT");
});

it("inserts into a new tab that became active before it opened its note", async () => {
  const env = await setup();
  const earlier = env.note("Earlier.md");
  env.activate(earlier);
  const fresh = env.note("Fresh.md");
  const view = fresh.leaf.view;
  env.show(
    fresh,
    stubService<WorkspaceLeaf["view"] & { file: null }>("View", {
      file: null,
      getViewType: () => "empty",
    }),
  );
  env.activate(fresh);
  env.show(fresh, view);
  env.activate(env.library);

  await env.actions.insertCitation(KEY);
  expect(fresh.text()).toBe("[@vaswani2017]LEFT RIGHT");
  expect(earlier.text()).toBe("LEFT RIGHT");
});

it("shows the message of an inert Citation Template and inserts nothing", async () => {
  const env = await setup(undefined, () => ({
    inert: "The Citation Template is inert",
  }));
  const draft = env.note("Draft.md");
  env.activate(draft);
  env.activate(env.library);

  await env.actions.insertCitation(KEY);

  expect(draft.text()).toBe("LEFT RIGHT");
  expect(env.record).not.toHaveBeenCalled();
  expect(env.notifier.notices.map((notice) => notice.messages)).toEqual([
    ["The Citation Template is inert"],
  ]);
});

it("logs a Citation Template failure as a failed Item action and inserts nothing", async () => {
  const broken = new Error("The template engine failed");
  const env = await setup(undefined, () => {
    throw broken;
  });
  const draft = env.note("Draft.md");
  env.activate(draft);
  env.activate(env.library);
  const logs = captureLogRecords();
  cleanup.defer(logs.release);

  await env.actions.insertCitation(KEY);

  expect(draft.text()).toBe("LEFT RIGHT");
  expect(env.record).not.toHaveBeenCalled();
  const warnings = logs.records.filter(
    (record) =>
      record.rawMessage === "The Library View could not run an Item action",
  );
  expect(warnings).toHaveLength(1);
  const [{ error }] = warnings[0]!.properties["details"] as [
    { error: Cause.Cause<unknown> },
  ];
  expect(Cause.hasFails(error)).toBe(true);
  expect(Cause.squash(error)).toMatchObject({
    _tag: "CitationRenderFailed",
    cause: broken,
  });
});

it("passes over a note in Reading view, which shows no editor, and inserts nowhere where it finds no note", async () => {
  const env = await setup();
  const editing = env.note("Editing.md");
  const reading = env.note("Reading.md", "preview");
  env.activate(editing);
  env.activate(reading);
  env.activate(env.library);

  await env.actions.insertCitation(KEY);
  expect(editing.text()).toBe("[@vaswani2017]LEFT RIGHT");

  env.close(editing);
  await env.actions.insertCitation(KEY);
  expect(reading.text()).toBe("LEFT RIGHT");
  expect(env.record).toHaveBeenCalledTimes(1);
});

it("parts a dropped or inserted citation from the word before it with a space, and adds none at a line start", async () => {
  const env = await setup();
  const draft = env.note("Draft.md");
  env.activate(draft);
  env.activate(env.library);
  const view = draft.leaf.view as MarkdownView;
  const target = (at: number) => ({
    editor: view.editor,
    info: view as MarkdownFileInfo,
    at,
  });

  await env.actions.insertCitation(KEY, target(4));
  expect(draft.text()).toBe("LEFT [@vaswani2017] RIGHT");
  await env.actions.insertCitation(KEY, target(0));
  expect(draft.text()).toBe("[@vaswani2017]LEFT [@vaswani2017] RIGHT");
  const { cm } = view.editor;
  cm.dispatch({ selection: { anchor: cm.state.doc.length } });
  await env.actions.insertCitation(KEY);
  expect(draft.text()).toBe(
    "[@vaswani2017]LEFT [@vaswani2017] RIGHT [@vaswani2017]",
  );
  expect(env.record).toHaveBeenCalledTimes(3);
  expect(env.record).toHaveBeenLastCalledWith(KEY, "cited");
});

it("records no citation when the destination changes under an asynchronous row insert", async () => {
  const env = await setup();
  const draft = env.note("Draft.md");
  env.activate(draft);
  env.activate(env.library);

  const insert = env.actions.insertCitation(KEY);
  (draft.leaf.view as MarkdownView).editor.cm.dispatch({
    changes: { from: 0, to: 0, insert: "changed " },
  });
  await insert;

  expect(draft.text()).toBe("changed LEFT RIGHT");
  expect(env.record).not.toHaveBeenCalled();
});

it("records a copied citation key only after the clipboard accepts it", async () => {
  const env = await setup();
  const write = vi.spyOn(navigator.clipboard, "writeText");
  write.mockResolvedValueOnce();

  await env.actions.copyCitationKey(KEY);

  expect(write).toHaveBeenCalledExactlyOnceWith("vaswani2017");
  expect(env.record).toHaveBeenCalledExactlyOnceWith(KEY, "cited");

  write.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  await env.actions.copyCitationKey(KEY);

  expect(env.record).toHaveBeenCalledTimes(1);
  expect(env.notifier.notices.map((notice) => notice.messages)).toEqual([
    [m.graph_citations_citekey_copied()],
    [m.graph_citations_citekey_copy_failed()],
  ]);
});

effectIt.effect(
  "each item command releases its resources when it finishes",
  () =>
    Effect.gen(function* () {
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() => makeLibraryHost()),
      );
      const stop = host.registry.mount(libraryItemCommand);
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const released = vi.fn();
      host.registry.set(
        libraryItemCommand,
        Effect.acquireRelease(Effect.void, () => Effect.sync(released)),
      );
      yield* whenAtom(
        host.registry,
        libraryItemCommand,
        (run) => !AsyncResult.isInitial(run) && !run.waiting,
      );
      expect(released).toHaveBeenCalledTimes(1);
    }),
);

effectIt.effect(
  "a second item command keeps a pending command's resource open",
  () =>
    Effect.gen(function* () {
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() => makeLibraryHost()),
      );
      const stop = host.registry.mount(libraryItemCommand);
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const released = vi.fn();
      const second = vi.fn();
      const secondRan = yield* Deferred.make<void>();
      host.registry.set(
        libraryItemCommand,
        Effect.gen(function* () {
          yield* Effect.acquireRelease(Effect.void, () =>
            Effect.sync(released),
          );
          started.resolve();
          yield* Effect.promise(() => finish.promise);
        }),
      );
      yield* Effect.promise(() => started.promise);
      host.registry.set(
        libraryItemCommand,
        Effect.sync(second).pipe(
          Effect.andThen(Deferred.succeed(secondRan, undefined)),
        ),
      );
      yield* Deferred.await(secondRan);
      expect(second).toHaveBeenCalledOnce();
      expect(released).not.toHaveBeenCalled();
      finish.resolve();
      yield* whenAtom(
        host.registry,
        libraryItemCommand,
        (run) => !AsyncResult.isInitial(run) && !run.waiting,
      );
      expect(released).toHaveBeenCalledTimes(1);
    }),
);

it("does not show a clipboard outcome after the registry closes", async () => {
  const env = await setup();
  const started = Promise.withResolvers<void>();
  const copied = Promise.withResolvers<void>();
  vi.spyOn(navigator.clipboard, "writeText").mockImplementationOnce(() => {
    started.resolve();
    return copied.promise;
  });
  env.raw.copyCitationKey(KEY);
  await started.promise;
  await env.host.close();
  copied.resolve();
  await copied.promise;
  expect(env.notifier.notices).toEqual([]);
  expect(env.record).not.toHaveBeenCalled();
});

it("shows the missing citation destination through Notifier", async () => {
  const env = await setup();
  await env.actions.insertCitation(KEY);
  expect(env.notifier.notices.map((notice) => notice.messages)).toEqual([
    [m.library_view_cite_no_note()],
  ]);
});

it("gives the PDF to the host's opener where the vault has no folder on disk", async () => {
  const env = await setup();
  await env.actions.openPdf(KEY);
  expect(env.opened).toEqual([
    {
      target: { kind: "attachment", attachmentKey: "PDFA2345" },
      pane: false,
    },
  ]);
});

it("tells the user that a paper has no PDF where the vault has no folder on disk", async () => {
  const env = await setup();
  await env.actions.openPdf(NO_PDF_KEY);
  expect(env.opened).toEqual([]);
  expect(env.notifier.notices.map(({ messages }) => messages)).toEqual([
    [m.notice_no_pdf_attachment()],
  ]);
});

it("gives Open PDF to the open of the host where it has one, with no read of the paper and no opener", async () => {
  const asked: [string, unknown][] = [];
  const env = await setup(
    undefined,
    undefined,
    Option.some({
      openOrJoin: (itemKey, pane) => asked.push([itemKey, pane]),
      stop: () => {},
    }),
  );
  await env.actions.openPdf(KEY);
  expect({ asked, opened: env.opened }).toEqual({
    asked: [[KEY, false]],
    opened: [],
  });
});
