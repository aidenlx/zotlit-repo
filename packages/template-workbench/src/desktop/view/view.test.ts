import type { WorkbenchHostDeps as TemplateWorkbenchDeps } from "#__fixtures__/view.ts";
import type { DisplayNode } from "#core/data-tree/index.ts";
import { forceParsing } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, Queue } from "effect";
import { Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type {
  App,
  WorkspaceContainer,
  WorkspaceLeaf,
  WorkspaceRoot,
} from "obsidian";
import { SuggestModal, TFile } from "obsidian";
import { act } from "preact/test-utils";
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { defaults } from "@zotlit/notes/__fixtures__/settings.ts";
import { bindProfile } from "@zotlit/notes/obsidian/profile/bindings.ts";
import { answerConfirmation } from "@zotlit/obsidian-kit/__fixtures__/confirm.ts";
import { keymapApp } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { windowMigration } from "@zotlit/obsidian-kit/__fixtures__/window-migration.ts";
import {
  Menu,
  resetMockPlatform,
  setMockPlatform,
  TextFileView as MockTextFileView,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type {
  ItemView as MockItemView,
  MenuItem,
  Scope as MockScope,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { testRuntime } from "@zotlit/plugin-kernel/__fixtures__/runtime.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { MENU_SECTION } from "@zotlit/plugin-kernel/menu-section.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SearchTarget } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import type { SearchState } from "@zotlit/plugin-services/obsidian/item-lookup/search-state.ts";
import {
  formatPlainTemplateDocument,
  parsePlainTemplateDocument,
} from "@zotlit/templates/facade";
import {
  inProcessReadsService,
  memoryOpener,
  seedWorksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";

import {
  TEMPLATE_WORKBENCH_VIEW_TYPE,
  TemplateWorkbenchView,
  originatingNoteUpdateNotice,
  unpackedPartialNotices,
} from "./view.tsx";

import { whenAtom } from "#__fixtures__/atoms.ts";
import {
  answerPartialPrompt,
  partialPrompts,
} from "#__fixtures__/partial-prompt.ts";
import {
  chooseSample,
  makeWorkbenchHost,
  renderState,
  runRender,
  setViewItem,
  viewState,
} from "#__fixtures__/view.ts";
import { createRenderFixture } from "#__fixtures__/view/preview/render.ts";
import { workbenchOpens } from "#__fixtures__/workbench-opens.ts";
import { SAMPLE_ITEM_CHOICES } from "#core/editor/selection-data.ts";
import {
  captureRenderReport,
  emptyRender,
  formatRenderReport,
  renderIdentity,
  SAMPLE_ITEMS,
} from "#core/render/index.ts";
import { fieldForm } from "#obsidian/workbench-ui/index.tsx";

const menuEntries = (menu: Menu | null): MenuItem[] =>
  (menu?.items ?? []).flatMap((item) => [item, ...menuEntries(item.submenu)]);

const tokens = (scope: Element, selector: string) =>
  [...scope.querySelectorAll(selector)].map((node) => node.textContent);

const insertNode = (view: TemplateWorkbenchView, node: DisplayNode) =>
  view.insertField(fieldForm(node, view.fieldInsertion()).snippet);

const SOURCE = `---
id: paper
name: Paper
version: 1.0.0
contract: 2
language: liquid
filename: paper
---
A stable note.
--- zotlit:annotation ---
An annotation.
`;

const entered = <A>(answer: A) => {
  const signal = Deferred.makeUnsafe<void>();
  return {
    entered: Deferred.await(signal),
    answer: () => {
      Deferred.doneUnsafe(signal, Exit.void);
      return answer;
    },
  };
};

const watchModal = (method: "open" | "close") =>
  Effect.acquireDisposable(
    Effect.sync(() => {
      const calls = Effect.runSync(Queue.unbounded<unknown>());
      const original = SuggestModal.prototype[method];
      const spy = vi
        .spyOn(SuggestModal.prototype, method)
        .mockImplementation(function (this: SuggestModal<unknown>) {
          original.call(this);
          Queue.offerUnsafe(calls, this);
        });
      return Object.assign(spy, { next: Queue.take(calls) });
    }),
  );

const reach = <A>(
  registry: TemplateWorkbenchView["registry"],
  atom: Atom.Atom<A>,
  done: (value: A) => boolean,
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const values = yield* Queue.unbounded<A>();
      const release = registry.subscribe(
        atom,
        (value) => Queue.offerUnsafe(values, value),
        { immediate: true },
      );
      return { values, release };
    }),
    ({ values }) =>
      Effect.gen(function* () {
        while (!done(yield* Queue.take(values)));
      }),
    ({ release }) => Effect.sync(release),
  );

class TestTemplateWorkbenchView extends TemplateWorkbenchView {
  open() {
    return this.onOpen();
  }
  close() {
    return this.onClose();
  }
}

const deviceStorage = new Map<string, unknown>();
beforeEach(() => deviceStorage.clear());

const localStorageStub = {
  loadLocalStorage: (key: string) => deviceStorage.get(key) ?? null,
  saveLocalStorage: (key: string, value: unknown) => {
    deviceStorage.set(key, value);
  },
};

const container = stubService<WorkspaceContainer>("WorkspaceContainer", {
  focus: () => {},
});

function setup(
  deps: Partial<TemplateWorkbenchDeps> = { runtime: testRuntime() },
  sharedApp?: App,
  workspace?: Partial<Workspace["Service"]>,
) {
  const setActiveLeaf = vi.fn();
  const modify = vi.fn<(file: TFile, source: string) => Promise<void>>(
    async () => {},
  );
  const requestSaveLayout: App["workspace"]["requestSaveLayout"] =
    Object.assign(
      vi.fn(() => requestSaveLayout),
      {
        cancel: () => requestSaveLayout,
        run: () => undefined,
      },
    );
  const leaves: WorkspaceLeaf[] = [];
  const app =
    sharedApp ??
    stubService<App>("App", {
      ...keymapApp(),
      workspace: stubService<App["workspace"]>("Workspace", {
        rootSplit: stubService<WorkspaceRoot>("WorkspaceRoot", {}),
        getLeavesOfType: () => leaves,
        requestSaveLayout,
        trigger: vi.fn(),
        on: vi.fn(() => ({})),
        offref: vi.fn(),
        iterateAllLeaves: vi.fn(),
        revealLeaf: vi.fn(async () => {}),
        setActiveLeaf,
        getActiveFile: () => null,
      }),
      ...localStorageStub,
      vault: stubService<App["vault"]>("Vault", { modify }),
    });
  const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
    setViewState: vi.fn(async () => {}),
    updateHeader: vi.fn(),
    getContainer: () => container,
  });
  leaves.push(leaf);
  Object.defineProperty(leaf, "app", { value: app });
  const host = makeWorkbenchHost(
    {
      app,
      ...stubService<TemplateWorkbenchDeps>("TemplateWorkbenchDeps", {
        settings: stubService<TemplateWorkbenchDeps["settings"]>(
          "PluginSettings",
          {
            current: Effect.succeed(defaults),
            changes: Stream.empty,
          },
        ),
        bridge: stubService<TemplateWorkbenchDeps["bridge"]>("EffectBridge", {
          runSync: Effect.runSync,
        }),
        pluginVersion: "2.1.3",
        noteFeature: undefined,
        query: undefined,
        previewRender: undefined,
        render: undefined,
        profile: undefined,
        zoteroReads: stubService<TemplateWorkbenchDeps["zoteroReads"]>(
          "ZoteroReads",
          { state: "ready" },
        ),
        zoteroPref: stubService<TemplateWorkbenchDeps["zoteroPref"]>(
          "ZoteroPref",
          {
            dataDir: "/Zotero",
          },
        ),
        templates: stubService<TemplateWorkbenchDeps["templates"]>(
          "Templates",
          {
            loaded: true,
            "compile-status-changed": Stream.empty,
            getPartialNames: () => [],
            getPartialDocuments: () => [],
          },
        ),
        ...deps,
      }),
    },
    workspace ? { workspace } : {},
  );
  const view = new TestTemplateWorkbenchView(leaf, host.deps);
  host.own(() => view.close());
  leaf.view = view;
  const requestSave = vi.fn();
  view.requestSave = requestSave;
  view.setViewData(SOURCE, true);
  return { view, requestSave, leaf, setActiveLeaf, modify, app };
}

describe("TemplateWorkbenchView", () => {
  const originHarness = Effect.fnUntraced(function* () {
    const updateNote = vi.fn<
      NonNullable<TemplateWorkbenchDeps["noteFeature"]>["updateNote"]
    >(async () => ({
      bodyUpdated: true,
      duplicateRegionCount: 0,
    }));
    const waitUntilSettled = vi.fn(async () => "settled" as const);
    const profileOf = vi.fn<
      NonNullable<NonNullable<TemplateWorkbenchDeps["profile"]>["profileOf"]>
    >(() =>
      Effect.succeed({
        ok: true,
        profile: bindProfile(defaults, { selector: "default" }),
      }),
    );
    const h = setup({
      runtime: testRuntime(),
      noteFeature: stubService<
        NonNullable<TemplateWorkbenchDeps["noteFeature"]>
      >("NoteFeatureHandle", { updateNote }),
      profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
        "Profile",
        {
          profileOf,
        },
      ),
      templates: stubService<TemplateWorkbenchDeps["templates"]>("Templates", {
        waitUntilSettled,
        loaded: true,
        "compile-status-changed": Stream.empty,
      }),
    });
    const file = Object.assign(new TFile(), {
      path: "Literature/Original.md",
      basename: "Original",
    });
    const template = Object.assign(new TFile(), {
      path: "templates/paper.md",
      basename: "paper",
    });
    const getFileByPath = vi.fn(() => file);
    const getFileCache = vi.fn(() => ({
      frontmatter: { "zotero-key": "AAAAAAAA" },
    }));
    const read = vi.fn(async () => h.view.getViewData());
    Object.assign(h.app.vault, { getFileByPath, read });
    Object.assign(h.app, { metadataCache: { getFileCache } });
    h.view.file = template;
    yield* h.view.setOriginatingNote(file);
    return {
      ...h,
      file,
      template,
      updateNote,
      waitUntilSettled,
      getFileByPath,
      getFileCache,
      read,
      profileOf,
    };
  });

  it.effect(
    "keeps the later launch's note when an earlier Profile read finishes last",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        const earlierRead = Promise.withResolvers<void>();
        const read = entered(
          Effect.promise(() => earlierRead.promise).pipe(
            Effect.as({
              ok: true as const,
              profile: bindProfile(defaults, { selector: "default" }),
            }),
          ),
        );
        h.profileOf.mockImplementationOnce(read.answer);
        const later = Object.assign(new TFile(), {
          path: "Literature/Later.md",
          basename: "Later",
        });
        const earlier = yield* Effect.forkChild(
          h.view.setOriginatingNote(h.file),
          { startImmediately: true },
        );
        yield* read.entered;
        expect(h.profileOf).toHaveBeenCalledTimes(2);
        yield* h.view.setOriginatingNote(later);
        expect(h.view.originatingNote).toBe(later);
        earlierRead.resolve();
        expect(yield* Fiber.join(earlier)).toBeNull();
        expect(h.view.originatingNote).toBe(later);
      }),
  );

  it.effect(
    "updates the originating note after saving, independent of focus and preview selection",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        const saved = Promise.withResolvers<void>();
        const saving = entered(saved.promise);
        using save = vi
          .spyOn(MockTextFileView.prototype, "save")
          .mockImplementation(saving.answer);
        const other = Object.assign(new TFile(), { path: "Other.md" });
        using _activeFile = vi
          .spyOn(h.app.workspace, "getActiveFile")
          .mockReturnValue(other);
        setViewItem(h.view, { id: "BBBBBBBB", title: "Other paper" });
        const updating = yield* Effect.forkChild(
          h.view.updateOriginatingNote(),
          { startImmediately: true },
        );
        const again = yield* Effect.forkChild(h.view.updateOriginatingNote(), {
          startImmediately: true,
        });
        yield* saving.entered;
        expect(save).toHaveBeenCalledOnce();
        expect(h.view.registry.get(h.view.model.updating)).toBe(true);
        expect(h.updateNote).not.toHaveBeenCalled();
        saved.resolve();
        expect(yield* Fiber.join(again)).toBe(yield* Fiber.join(updating));
        expect(h.view.registry.get(h.view.model.updating)).toBe(false);
        expect(yield* Fiber.join(updating)).toMatchObject({
          outcome: "updated",
          name: "Original",
          result: { bodyUpdated: true },
        });
        expect(h.updateNote).toHaveBeenCalledExactlyOnceWith(h.file, {
          indexedKey: "AAAAAAAA",
          scope: "full",
          profile: "default",
          beforeWrite: expect.any(Function),
        });
      }),
  );

  it.effect(
    "waits for an automatic save already in progress before applying the latest edit",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        const pending = Promise.withResolvers<void>();
        const started = Promise.withResolvers<void>();
        using save = vi
          .spyOn(MockTextFileView.prototype, "save")
          .mockImplementationOnce(() => {
            started.resolve();
            return pending.promise;
          });
        const automatic = h.view.save();
        yield* Effect.promise(() => started.promise);
        const updating = yield* Effect.forkChild(
          h.view.updateOriginatingNote(),
          { startImmediately: true },
        );
        expect(h.updateNote).not.toHaveBeenCalled();
        pending.resolve();
        yield* Effect.promise(() => automatic);
        yield* Fiber.join(updating);
        expect(save).toHaveBeenCalledTimes(2);
        expect(h.updateNote).toHaveBeenCalledOnce();
      }),
  );

  it.effect.each(["rejected", "not-written"])(
    "reports a %s save without updating the note",
    (failure) =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        using save = vi.spyOn(MockTextFileView.prototype, "save");
        if (failure === "rejected")
          save.mockRejectedValue(new Error("disk full"));
        else h.read.mockResolvedValue("previously saved template");
        expect(yield* h.view.updateOriginatingNote()).toEqual({
          outcome: "save-failed",
          name: "Original",
        });
        expect(h.updateNote).not.toHaveBeenCalled();
      }),
  );

  it.effect.each(["deleted", "replaced"])(
    "refuses an origin that is %s while the template compiles",
    (change) =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        const compilation = Promise.withResolvers<"settled">();
        const compiling = entered(compilation.promise);
        h.waitUntilSettled.mockImplementation(compiling.answer);
        const updating = yield* Effect.forkChild(
          h.view.updateOriginatingNote(),
          { startImmediately: true },
        );
        yield* compiling.entered;
        expect(h.waitUntilSettled).toHaveBeenCalledOnce();
        h.getFileByPath.mockReturnValue(
          change === "deleted"
            ? null!
            : Object.assign(new TFile(), { path: h.file.path }),
        );
        compilation.resolve("settled");
        expect(yield* Fiber.join(updating)).toEqual({
          outcome: "unavailable",
          name: "Original",
        });
        expect(h.updateNote).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "names a successful metadata-only result and retains update failures",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        h.updateNote.mockResolvedValueOnce({
          bodyUpdated: false,
          duplicateRegionCount: 0,
          noManagedBlock: true,
        });
        const result = yield* h.view.updateOriginatingNote();
        expect(result).toMatchObject({
          outcome: "updated",
          name: "Original",
          result: { bodyUpdated: false, noManagedBlock: true },
        });
        expect(originatingNoteUpdateNotice(h.app, result)).toContain(
          "Original",
        );
        expect(originatingNoteUpdateNotice(h.app, result)).toContain(
          m.notice_updated_note_no_managed_block(),
        );
        const error = new Error("write failed");
        h.updateNote.mockRejectedValueOnce(error);
        expect(
          yield* Effect.flip(h.view.updateOriginatingNote()),
        ).toMatchObject({
          _tag: "OriginatingNoteUpdateError",
          note: "Original",
          cause: error,
        });
      }),
  );

  it.effect("stops quietly when the leaf closes before the note's write", () =>
    Effect.gen(function* () {
      const h = yield* originHarness();
      const waiting = Promise.withResolvers<"settled">();
      const compiling = entered(waiting.promise);
      h.waitUntilSettled.mockImplementationOnce(compiling.answer);
      const stopping = yield* Effect.forkChild(h.view.updateOriginatingNote(), {
        startImmediately: true,
      });
      yield* compiling.entered;
      expect(h.waitUntilSettled).toHaveBeenCalledOnce();
      yield* Effect.promise(() => h.view.close());
      const exit = yield* Fiber.await(stopping);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true,
      );
      expect(h.view.registry.get(h.view.model.updating)).toBe(false);
      expect(h.updateNote).not.toHaveBeenCalled();
    }),
  );

  it.effect("signals closing before the close waits for running work", () =>
    Effect.gen(function* () {
      const h = yield* originHarness();
      let closingSeen = false;
      const seen = h.view.closing.then(() => {
        closingSeen = true;
      });
      expect(closingSeen).toBe(false);
      yield* Effect.promise(() => h.view.close());
      yield* Effect.promise(() => seen);
      expect(closingSeen).toBe(true);
    }),
  );

  it.effect("waits for the note's write when the leaf closes during it", () =>
    Effect.gen(function* () {
      const h = yield* originHarness();
      const write = Promise.withResolvers<{
        bodyUpdated: boolean;
        duplicateRegionCount: number;
      }>();
      const writing = entered(write.promise);
      h.updateNote.mockImplementationOnce(writing.answer);
      const updating = yield* Effect.forkChild(h.view.updateOriginatingNote(), {
        startImmediately: true,
      });
      yield* writing.entered;
      expect(h.updateNote).toHaveBeenCalledOnce();
      const order: string[] = [];
      void write.promise.then(() => order.push("written"));
      const closing = h.view.close().then(() => {
        order.push("closed");
      });
      yield* Effect.promise(() => h.view.closing);
      expect(order).toEqual([]);
      write.resolve({ bodyUpdated: true, duplicateRegionCount: 0 });
      yield* Effect.promise(() => closing);
      expect(order).toEqual(["written", "closed"]);
      yield* Fiber.await(updating);
    }),
  );

  it.effect(
    "waits for the template's save when the leaf closes during it",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        const saved = Promise.withResolvers<void>();
        const saving = entered(saved.promise);
        using save = vi
          .spyOn(MockTextFileView.prototype, "save")
          .mockImplementationOnce(saving.answer);
        const updating = yield* Effect.forkChild(
          h.view.updateOriginatingNote(),
          { startImmediately: true },
        );
        yield* saving.entered;
        expect(save).toHaveBeenCalledOnce();
        const order: string[] = [];
        void saved.promise.then(() => order.push("saved"));
        const closing = h.view.close().then(() => {
          order.push("closed");
        });
        yield* Effect.promise(() => h.view.closing);
        expect(order).toEqual([]);
        saved.resolve();
        yield* Effect.promise(() => closing);
        expect(order).toEqual(["saved", "closed"]);
        expect(Exit.isSuccess(yield* Fiber.await(updating))).toBe(false);
        expect(h.updateNote).not.toHaveBeenCalled();
      }),
  );

  it.effect("keeps the existing template diagnostic on a refused update", () =>
    Effect.gen(function* () {
      const h = yield* originHarness();
      const result = {
        bodyUpdated: false,
        duplicateRegionCount: 0,
        diagnostic: {
          code: "missing-literature-note-template" as const,
          document: "missing.md",
          hint: "Restore the template",
        },
      };
      h.updateNote.mockResolvedValueOnce(result);
      const outcome = yield* h.view.updateOriginatingNote();
      expect(outcome).toEqual({ outcome: "refused", name: "Original", result });
      expect(originatingNoteUpdateNotice(h.app, outcome)).toBe(
        m.notice_literature_note_template_missing({ document: "missing.md" }),
      );
    }),
  );

  it.effect(
    "rejects an edit saved during the final disk read after compilation settled",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        h.read
          .mockImplementationOnce(async () => h.view.getViewData())
          .mockImplementationOnce(async () => {
            h.view.controller.setManifestKey("name", "New edit");
            return h.view.getViewData();
          });
        expect(yield* h.view.updateOriginatingNote()).toEqual({
          outcome: "not-ready",
          name: "Original",
        });
        expect(h.updateNote).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "guards the originating target when the note operation reaches its write boundary",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        h.updateNote.mockImplementationOnce(async (_file, options) => {
          h.getFileByPath.mockReturnValue(
            Object.assign(new TFile(), { path: h.file.path }),
          );
          options.beforeWrite?.();
          return { bodyUpdated: true, duplicateRegionCount: 0 };
        });
        expect(yield* h.view.updateOriginatingNote()).toEqual({
          outcome: "unavailable",
          name: "Original",
        });
      }),
  );

  it.effect(
    "sends the user back to Customize when the note's Zotero key changed",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        h.updateNote.mockResolvedValueOnce({
          bodyUpdated: false,
          duplicateRegionCount: 0,
          diagnostic: {
            code: "literature-note-key-changed",
            hint: "",
            indexedKey: "AAAAAAAA",
            path: h.file.path,
          },
        });
        const outcome = yield* h.view.updateOriginatingNote();
        expect(outcome).toEqual({ outcome: "unavailable", name: "Original" });
        expect(originatingNoteUpdateNotice(h.app, outcome)).toBe(
          m.template_workbench_update_unavailable({ name: "Original" }),
        );
      }),
  );

  it.effect(
    "updates while the note's metadata cache has not parsed its latest write",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        h.updateNote.mockImplementationOnce(async (_file, options) => {
          h.getFileCache.mockReturnValue(null as never);
          options.beforeWrite?.();
          return { bodyUpdated: true, duplicateRegionCount: 0 };
        });
        expect(yield* h.view.updateOriginatingNote()).toMatchObject({
          outcome: "updated",
          name: "Original",
        });
      }),
  );

  it.effect("names a launch note this editor cannot update", () =>
    Effect.gen(function* () {
      const h = yield* originHarness();
      h.getFileCache.mockReturnValue(null as never);
      expect(yield* h.view.setOriginatingNote(h.file)).toBe("Original");
      expect(h.view.originatingNote).toBeNull();
    }),
  );

  it.effect(
    "clears the action when the editor is opened without an originating note",
    () =>
      Effect.gen(function* () {
        const h = yield* originHarness();
        yield* h.view.setOriginatingNote(null);
        yield* h.view.updateOriginatingNote();
        expect(h.view.originatingNote).toBeNull();
        expect(h.updateNote).not.toHaveBeenCalled();
      }),
  );

  it("clears an arrival after a fresh matching success and retains its report", async () => {
    await using cleanup = new AsyncDisposableStack();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    cleanup.defer(() => copy.mockRestore());
    const { view } = setup({
      runtime: testRuntime(),
      render: (request) =>
        Effect.succeed({
          ...emptyRender(renderIdentity(request)),
          creationBody: "Repaired note",
        }),
    });
    const file = new TFile();
    file.path = "templates/paper.md";
    view.file = file;
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    await act(async () =>
      chooseSample(view, SAMPLE_ITEMS[0]!, { live: false }),
    );
    const run = async () => {
      const attempt = renderState(view).attempt;
      await act(async () => {
        runRender(view);
        await whenAtom(
          view.registry,
          view.workbench.scheduler.state,
          (state) => state.attempt > attempt,
        );
      });
    };
    await run();
    const diagnostic = {
      code: "missing-partial" as const,
      params: { name: "venue-line" },
      part: "render" as const,
    };
    const report = captureRenderReport({
      diagnostic,
      identity: {
        sourceRevision: "",
        snapshotRevision: SAMPLE_ITEMS[0]!.revision,
      },
      trigger: "explicit",
      sequence: 0,
      capturedAt: "2026-09-13T00:00:00Z",
      context: { document: file.path },
    });
    await act(async () =>
      view.explainArrival({ diagnostic: { ...diagnostic, report } }),
    );
    expect(view.contentEl.textContent).toContain(
      m.workbench_problems_object_partial({ name: "venue-line" }),
    );
    expect(view.contentEl.textContent).not.toContain(
      m.workbench_problems_none(),
    );
    await act(async () => chooseSample(view, SAMPLE_ITEMS[1]!));
    await run();
    expect(view.contentEl.textContent).toContain(
      m.workbench_problems_object_partial({ name: "venue-line" }),
    );
    await act(async () => chooseSample(view, SAMPLE_ITEMS[0]!));
    await run();
    expect(view.contentEl.textContent).toContain(m.workbench_problems_none());
    expect(view.contentEl.textContent).toContain(
      m.workbench_problems_copy_last(),
    );
    const copyLast = [...view.contentEl.querySelectorAll("button")].find(
      (button) => button.textContent === m.workbench_problems_copy_last(),
    )!;
    await act(async () => copyLast.click());
    expect(copy).toHaveBeenCalledExactlyOnceWith(formatRenderReport(report));
  });

  it("clears a repaired Annotation arrival while a Property failure remains", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup({
      runtime: testRuntime(),
      render: (request) =>
        Effect.succeed({
          ...emptyRender(renderIdentity(request)),
          annotation: "Repaired annotation",
          diagnostics: [
            {
              code: "property-error",
              part: "properties",
              params: { key: "title" },
              position: 1,
            },
          ],
        }),
    });
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    await act(async () => {
      chooseSample(view, SAMPLE_ITEMS[0]!, { live: false });
      view.explainArrival({
        diagnostic: {
          code: "render-error",
          part: "annotation",
          message: "Old format failure",
        },
      });
    });
    const attempt = renderState(view).attempt;
    await act(async () => {
      runRender(view);
      await whenAtom(
        view.registry,
        view.workbench.scheduler.state,
        (state) => state.attempt > attempt,
      );
    });
    expect(view.contentEl.textContent).toContain(
      m.workbench_problems_resolved(),
    );
    const next = [...view.contentEl.querySelectorAll("button")].find(
      (button) => button.textContent === m.workbench_problems_next(),
    )!;
    await act(async () => next.click());
    expect(view.contentEl.textContent).toContain(
      m.workbench_problems_object_property({ key: "title" }),
    );
  });

  it("keeps a Note arrival when its render_annotation call still prevents note output", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup({
      runtime: testRuntime(),
      render: (request) =>
        Effect.succeed({
          ...emptyRender(renderIdentity(request)),
          diagnostics: [{ code: "render-error", part: "annotation" }],
        }),
    });
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    await act(async () => {
      chooseSample(view, SAMPLE_ITEMS[0]!, { live: false });
      view.explainArrival({
        diagnostic: {
          code: "missing-partial",
          part: "render",
          params: { name: "venue-line" },
        },
      });
    });
    const attempt = renderState(view).attempt;
    await act(async () => {
      runRender(view);
      await whenAtom(
        view.registry,
        view.workbench.scheduler.state,
        (state) => state.attempt > attempt,
      );
    });
    expect(view.contentEl.textContent).not.toContain(
      m.workbench_problems_resolved(),
    );
    expect(view.contentEl.textContent).toContain(
      m.workbench_problems_object_partial({ name: "venue-line" }),
    );
  });

  it("shows only Markdown marker hints alongside Liquid tokens", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    view.setViewData(
      SOURCE.replace(
        "A stable note.",
        "# Heading {{ zt.title }}\n> Quote\n- List\n`{{ zt.title }}`\n```\n{{ zt.title }}\n```",
      ),
      true,
    );
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    const editor = EditorView.findFromDOM(
      view.contentEl.querySelector(".cm-editor")!,
    )!;
    await act(() => {
      expect(forceParsing(editor, editor.state.doc.length, 1_000)).toBe(true);
    });
    expect(
      tokens(view.contentEl, `.${themeHook.templateMarkdownMarker}`),
    ).toEqual(["#", ">", "-"]);
    expect(
      tokens(view.contentEl, `.${themeHook.templateMarkdownListMarker}`),
    ).toEqual(["-"]);
    expect(tokens(view.contentEl, `.${themeHook.templateProperty}`)).toEqual([
      "title",
      "title",
      "title",
    ]);
  });

  it.each(["liquid", "eta"])(
    "uses %s in Annotation, filename, and Advanced",
    async (engine) => {
      await using cleanup = new AsyncDisposableStack();
      const { view } = setup();
      const tag =
        engine === "eta" ? "<%= zt.title %>" : "{{ zt.title | downcase }}";
      view.setViewData(
        SOURCE.replace("language: liquid", `language: ${engine}`)
          .replace("filename: paper", `filename: '${tag}'`)
          .replace("An annotation.", `# ${tag}`),
        true,
      );
      cleanup.defer(() => act(async () => view.close()));
      await act(async () => view.open());
      const shown = () =>
        view.contentEl.querySelector(
          '[data-workbench-mode="source"]:not([hidden]), [role="tabpanel"]:not([hidden])',
        ) ?? view.contentEl;
      for (const tab of ["annotation", "name"] as const) {
        await act(async () => view.change.setTab(tab));
        expect(tokens(shown(), `.${themeHook.templateDelimiter}`)).toEqual(
          engine === "eta" ? ["<%=", "%>"] : ["{{", "}}"],
        );
      }
      await act(async () => view.change.setAdvanced(true));
      expect(tokens(shown(), `.${themeHook.templateFrontmatter}`)).toContain(
        "id: paper",
      );
      expect(tokens(shown(), `.${themeHook.templateDelimiter}`)).toEqual(
        engine === "eta"
          ? ["<%=", "%>", "<%=", "%>"]
          : ["{{", "}}", "{{", "}}"],
      );
      expect(tokens(shown(), `.${themeHook.templateMarkdownMarker}`)).toEqual([
        "#",
      ]);
    },
  );

  it("mounts Note and Annotation editors once as they are visited", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    const note = view.contentEl.querySelector<HTMLElement>(".cm-editor")!;
    expect(view.contentEl.querySelectorAll(".cm-editor")).toHaveLength(1);

    await act(async () => view.change.setTab("annotation"));
    const editors = view.contentEl.querySelectorAll<HTMLElement>(".cm-editor");
    expect(editors).toHaveLength(2);
    expect([...editors]).toContain(note);
    const annotation = editors[1]!;

    await act(async () => view.change.setTab("note"));
    expect([...view.contentEl.querySelectorAll(".cm-editor")]).toEqual([
      note,
      annotation,
    ]);
  });

  it("retains visited Basic editors when switching through Source", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    const note = view.contentEl.querySelector<HTMLElement>(".cm-editor")!;
    await act(async () => view.change.setTab("annotation"));
    const annotation =
      view.contentEl.querySelectorAll<HTMLElement>(".cm-editor")[1]!;

    await act(async () => view.change.setAdvanced(true));
    const source = view.contentEl.querySelector<HTMLElement>(
      '[data-workbench-mode="source"] .cm-editor',
    )!;
    const sourcePanel = source.closest<HTMLElement>("[data-workbench-mode]")!;
    const annotationPanel =
      annotation.closest<HTMLElement>('[role="tabpanel"]')!;
    expect(sourcePanel.hidden).toBe(false);
    expect(annotationPanel.hidden).toBe(true);
    await act(async () => view.change.setAdvanced(false));

    expect(view.contentEl.contains(note)).toBe(true);
    expect(view.contentEl.contains(annotation)).toBe(true);
    expect(view.contentEl.contains(source)).toBe(true);
    expect(sourcePanel.hidden).toBe(true);
    expect(annotationPanel.hidden).toBe(false);

    await act(async () => view.change.setAdvanced(true));
    expect(
      view.contentEl.querySelector('[data-workbench-mode="source"] .cm-editor'),
    ).toBe(source);
  });

  it("retains the Name and Properties editors across tab switches", async () => {
    await using cleanup = new AsyncDisposableStack();
    const source = `---
id: paper
name: Paper
version: 1.0.0
contract: 2
language: liquid
filename: paper
frontmatter:
  - key: title
    expr: zt.title
    merge: replace
---
A stable note.
--- zotlit:annotation ---
An annotation.
`;
    const { view } = setup();
    view.setViewData(source, true);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());

    const filename = () =>
      view.contentEl.querySelector<HTMLElement>(
        '[data-part="filename-editor"] .cm-editor',
      )!;
    await act(async () => view.change.setTab("name"));
    const name = filename();
    expect(name).not.toBeNull();
    await act(async () => view.change.setTab("note"));
    await act(async () => view.change.setTab("name"));
    expect(filename()).toBe(name);

    const expression = () =>
      view.contentEl.querySelector<HTMLElement>(
        '[data-part="expression"] .cm-editor',
      )!;
    await act(async () => view.change.setTab("properties"));
    await act(async () =>
      view.setPresentation({ selected: 1, reveal: null, fieldFocus: null }),
    );
    const expr = expression();
    expect(expr).not.toBeNull();
    await act(async () => view.change.setTab("note"));
    await act(async () => view.change.setTab("properties"));
    expect(expression()).toBe(expr);
  });

  it("keeps Eta wrapping and undo when switching to Advanced", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    const source = SOURCE.replace("language: liquid", "language: eta").replace(
      "A stable note.",
      "title",
    );
    view.setViewData(source, true);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    const editor = EditorView.findFromDOM(
      view.contentEl.querySelector(".cm-editor")!,
    )!;
    await act(async () => {
      editor.dispatch({ selection: { anchor: 0, head: 5 } });
      for (const text of ["<", "%"]) {
        const { from, to } = editor.state.selection.main;
        const insert = () =>
          editor.state.update({
            changes: { from, to, insert: text },
            selection: { anchor: from + text.length },
            userEvent: "input.type",
          });
        if (
          !editor.state
            .facet(EditorView.inputHandler)
            .some((handler) => handler(editor, from, to, text, insert))
        )
          editor.dispatch(insert());
      }
    });
    expect(view.getViewData()).toContain("<% title %>");
    expect(editor.state.selection.main.from).toBe(3);
    expect(editor.state.selection.main.to).toBe(8);
    await act(async () => view.change.setAdvanced(true));
    await act(async () => {
      view.controller.undo();
    });
    expect(view.getViewData()).toBe(source);
  });

  it("keeps Liquid colors in a multiline YAML filename", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    view.setViewData(
      SOURCE.replace(
        "filename: paper",
        "filename: |\n  prefix {{ zt.title\n  | downcase }} suffix",
      ),
      true,
    );
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    await act(async () => view.change.setAdvanced(true));
    expect(tokens(view.contentEl, `.${themeHook.templateDelimiter}`)).toEqual([
      "{{",
      "}}",
    ]);
    expect(
      view.contentEl.querySelector(`.${themeHook.templateFilter}`)?.textContent,
    ).toBe("downcase");
  });

  it("selects basic Eta highlighting in the mounted Note pane", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    view.setViewData(
      SOURCE.replace("language: liquid", "language: eta").replace(
        "A stable note.",
        "<%= zt.title %>",
      ),
      true,
    );
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    expect(tokens(view.contentEl, `.${themeHook.templateDelimiter}`)).toEqual([
      "<%=",
      "%>",
    ]);
    expect(tokens(view.contentEl, `.${themeHook.templateProperty}`)).toEqual(
      [],
    );
  });

  it("updates the CodeMirror root after a native window move and keeps its document history", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    const frame = cleanup.adopt(document.createElement("iframe"), (element) =>
      element.remove(),
    );
    cleanup.defer(() => act(async () => view.close()));
    document.body.append(frame);
    document.body.append(view.contentEl);
    await act(async () => view.open());
    const controller = view.controller;
    await act(async () => {
      controller.setManifestKey("name", "Moved paper");
    });
    const element = view.contentEl.querySelector<HTMLElement>(".cm-editor")!;
    const editor = EditorView.findFromDOM(element)!;
    frame.contentDocument!.body.append(view.contentEl);
    view.onResize();
    expect(editor.root).toBe(frame.contentDocument);
    expect(view.controller).toBe(controller);
    expect(view.getViewData()).toContain("name: Moved paper");
    await act(async () => {
      controller.undo();
    });
    expect(view.getViewData()).toBe(SOURCE);
  });

  it("keeps a file-known Default disabled when opened with invalid source", async () => {
    await using cleanup = new AsyncDisposableStack();
    const path = "templates/zotlit-profile.default.md";
    const { view } = setup({
      runtime: testRuntime(),
      profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
        "Profile",
        {
          defaultDocumentPath: Effect.succeed(path),
        },
      ),
    });
    const file = new TFile();
    file.path = path;
    view.file = file;
    view.setViewData("---\nid: [", true);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    await act(async () => view.change.setTab("match"));
    expect(viewState(view).tab).toBe("note");
    const match = [
      ...view.contentEl.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ].find((tab) => tab.textContent === m.workbench_tab_match())!;
    expect(match.disabled).toBe(true);
    await act(async () => view.change.setTab("name"));
    expect(
      [...view.contentEl.querySelectorAll("button")].some(
        (button) => button.textContent === m.workbench_open_settings(),
      ),
    ).toBe(false);
  });

  it("keeps view actions in sync across edits and document replacement", async () => {
    const { view } = setup();
    await act(async () => view.open());
    const action = (title: string) =>
      (view as unknown as MockItemView).actions.find(
        (element) => element.getAttribute("aria-label") === title,
      )!;
    const undo = action("Undo");
    const redo = action("Redo");
    const source = action("Source");
    expect(undo.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      view.controller.setManifestKey("name", "Edited");
    });
    expect(undo.getAttribute("aria-disabled")).toBe("false");
    await act(async () => undo.click());
    expect(view.getViewData()).toBe(SOURCE);
    expect(redo.getAttribute("aria-disabled")).toBe("false");
    await act(async () => redo.click());
    expect(view.getViewData()).toContain("name: Edited");
    await act(async () => source.click());
    expect(viewState(view).advanced).toBe(true);
    expect(source.getAttribute("aria-pressed")).toBe("true");
    await act(async () => view.setViewData(SOURCE, true));
    expect(undo.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      view.controller.setManifestKey("name", "Second");
    });
    expect(undo.getAttribute("aria-disabled")).toBe("false");
    await act(async () => undo.click());
    expect(view.getViewData()).toBe(SOURCE);
    await act(async () => view.close());
  });

  it.effect(
    "inspects Default without creation or edits, then binds before native save requests",
    () =>
      Effect.gen(function* () {
        const file = new TFile();
        file.path = "templates/zotlit-profile.default.md";
        const pending = Promise.withResolvers<{
          file: TFile;
          created: boolean;
        }>();
        const materializing = entered(Effect.promise(() => pending.promise));
        const materializeDefault = vi.fn(materializing.answer);
        const { view, requestSave } = setup({
          runtime: testRuntime(),
          profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
            "Profile",
            {
              defaultDocumentPath: Effect.succeed(
                "templates/zotlit-profile.default.md",
              ),
              getSource: () => Effect.succeed(SOURCE),
              getBuiltInSource: Effect.succeed(SOURCE),
              materializeDefault: Effect.suspend(materializeDefault),
            },
          ),
        });
        yield* Effect.promise(() =>
          view.setState({ defaultDraft: true, file: null }, { history: false }),
        );
        const controller = view.controller;
        controller.setManifestKey("name", "Typing attempt");
        expect(controller.undo()).toBe(false);
        expect(controller.redo()).toBe(false);
        expect(view.getViewData()).toBe(SOURCE);
        expect(materializeDefault).not.toHaveBeenCalled();
        const creating = yield* Effect.forkChild(view.customizeDefault(), {
          startImmediately: true,
        });
        expect(view.registry.get(view.model.customization) === "pending").toBe(
          true,
        );
        const again = yield* Effect.forkChild(view.customizeDefault(), {
          startImmediately: true,
        });
        yield* materializing.entered;
        expect(materializeDefault).toHaveBeenCalledExactlyOnceWith();
        controller.setManifestKey("name", "Pending attempt");
        pending.resolve({ file, created: true });
        yield* Fiber.join(creating);
        yield* Fiber.join(again);
        expect(materializeDefault).toHaveBeenCalledOnce();
        expect(view.controller).toBe(controller);
        expect(controller.readOnly).toBe(false);
        expect(requestSave).not.toHaveBeenCalled();
        controller.dispatch({
          changes: {
            from: 0,
            to: controller.source.length,
            insert: "invalid source",
          },
        });
        expect(view.getViewData()).toBe("invalid source");
        expect(requestSave).toHaveBeenCalledOnce();
        controller.undo();
        expect(view.getViewData()).toBe(SOURCE);
        controller.redo();
        expect(view.getViewData()).toBe("invalid source");
        expect(requestSave).toHaveBeenCalledTimes(3);
      }),
  );

  it.effect(
    "keeps values readable after creation failure and retries only at Customize",
    () =>
      Effect.gen(function* () {
        const file = new TFile();
        const materializeDefault = vi
          .fn()
          .mockReturnValueOnce(
            Effect.fail(
              new VaultError({
                operation: "create",
                path: "templates/zotlit-profile.default.md",
                message: "Disk full",
                cause: null,
              }),
            ),
          )
          .mockReturnValue(Effect.succeed({ file, created: true }));
        const { view, requestSave, leaf, setActiveLeaf } = setup({
          runtime: testRuntime(),
          profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
            "Profile",
            {
              defaultDocumentPath: Effect.succeed(
                "templates/zotlit-profile.default.md",
              ),
              getSource: () => Effect.succeed(SOURCE),
              getBuiltInSource: Effect.succeed(SOURCE),
              materializeDefault: Effect.suspend(materializeDefault),
            },
          ),
        });
        yield* Effect.promise(() =>
          view.setState({ defaultDraft: true }, { history: false }),
        );
        yield* view.customizeDefault();
        expect(view.registry.get(view.model.customization) === "failed").toBe(
          true,
        );
        expect(view.registry.get(view.model.customization) === "pending").toBe(
          false,
        );
        view.controller.setManifestKey("name", "Attempt after failure");
        view.controller.undo();
        expect(view.getViewData()).toBe(SOURCE);
        expect(materializeDefault).toHaveBeenCalledOnce();
        expect(requestSave).not.toHaveBeenCalled();
        expect(setActiveLeaf).not.toHaveBeenCalled();
        yield* view.customizeDefault();
        expect(view.registry.get(view.model.customization) === "failed").toBe(
          false,
        );
        expect(view.isDefaultDraft).toBe(false);
        expect(setActiveLeaf).toHaveBeenCalledExactlyOnceWith(leaf, {
          focus: true,
        });
      }),
  );

  it.effect(
    "opens competing Default bytes without adding built-in source to Undo",
    () =>
      Effect.gen(function* () {
        const file = new TFile();
        const { view, leaf, requestSave, modify } = setup({
          runtime: testRuntime(),
          profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
            "Profile",
            {
              defaultDocumentPath: Effect.succeed(
                "templates/zotlit-profile.default.md",
              ),
              getSource: () => Effect.succeed(SOURCE),
              getBuiltInSource: Effect.succeed(SOURCE),
              materializeDefault: Effect.succeed({ file, created: false }),
            },
          ),
        });
        const existing = SOURCE.replace(
          "name: Paper",
          "name: Existing Default",
        );
        vi.spyOn(leaf, "setViewState").mockImplementation(async () => {
          view.setViewData(existing, true);
        });
        yield* Effect.promise(() =>
          view.setState({ defaultDraft: true }, { history: false }),
        );
        yield* view.customizeDefault();
        expect(view.getViewData()).toBe(existing);
        expect(view.controller.undo()).toBe(false);
        expect(requestSave).not.toHaveBeenCalled();
        expect(modify).not.toHaveBeenCalled();
      }),
  );

  it("shows read-only source and one inline retry after the Customize action fails", async () => {
    const materializeDefault = vi.fn().mockReturnValue(
      Effect.fail(
        new VaultError({
          operation: "create",
          path: "templates/zotlit-profile.default.md",
          message: "Disk full",
          cause: null,
        }),
      ),
    );
    const { view } = setup({
      runtime: testRuntime(),
      profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
        "Profile",
        {
          defaultDocumentPath: Effect.succeed(
            "templates/zotlit-profile.default.md",
          ),
          getSource: () => Effect.succeed(SOURCE),
          getBuiltInSource: Effect.succeed(SOURCE),
          materializeDefault: Effect.suspend(materializeDefault),
        },
      ),
    });
    document.body.append(view.contentEl);
    await act(async () => {
      await view.setState({ defaultDraft: true }, { history: false });
      await view.open();
    });
    const editor = EditorView.findFromDOM(
      view.contentEl.querySelector(".cm-editor")!,
    );
    expect(editor?.state.readOnly).toBe(true);
    const customize = Array.from(
      view.contentEl.querySelectorAll("button"),
    ).find(
      (button) => button.textContent === m.template_workbench_customize(),
    )!;
    await act(async () => {
      customize.click();
      await whenAtom(
        view.registry,
        view.model.customization,
        (customization) => customization === "failed",
      );
    });
    expect(view.contentEl.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(view.contentEl.textContent).toContain(
      m.settings_citation_engine_retry(),
    );
    expect(view.getViewData()).toBe(SOURCE);
    expect(materializeDefault).toHaveBeenCalledOnce();
    await act(async () => view.close());
    view.contentEl.remove();
  });

  it.effect("keeps a newly opened Profile when Default creation finishes", () =>
    Effect.gen(function* () {
      const file = new TFile();
      const pending = Promise.withResolvers<{
        file: TFile;
        created: boolean;
      }>();
      const { view, modify } = setup({
        runtime: testRuntime(),
        profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
          "Profile",
          {
            defaultDocumentPath: Effect.succeed(
              "templates/zotlit-profile.default.md",
            ),
            getSource: () => Effect.succeed(SOURCE),
            getBuiltInSource: Effect.succeed(SOURCE),
            materializeDefault: Effect.promise(() => pending.promise),
          },
        ),
      });
      yield* Effect.promise(() =>
        view.setState({ defaultDraft: true }, { history: false }),
      );
      const creating = yield* Effect.forkChild(view.customizeDefault(), {
        startImmediately: true,
      });
      yield* Effect.promise(() =>
        view.setState({ file: "other.md" }, { history: false }),
      );
      view.setViewData(SOURCE.replace("name: Paper", "name: Other"), true);
      const controller = view.controller;
      pending.resolve({ file, created: true });
      yield* Fiber.join(creating);
      expect(view.controller).toBe(controller);
      expect(view.getViewData()).toContain("name: Other");
      expect(modify).not.toHaveBeenCalled();
    }),
  );
  it.effect(
    "keeps an item selected while an older view restoration is loading",
    () =>
      Effect.gen(function* () {
        const loaded = Promise.withResolvers<void>();
        using _restore = vi
          .spyOn(MockTextFileView.prototype, "setState")
          .mockImplementationOnce(() => loaded.promise);
        const { view } = setup();
        const restoring = view.setState(
          { itemIndexedKey: null },
          { history: false },
        );
        const choice = SAMPLE_ITEM_CHOICES[0]!;
        expect(yield* view.selectItem(choice)).toBe(true);
        loaded.resolve();
        yield* Effect.promise(() => restoring);
        expect(viewState(view).item).toMatchObject({ id: choice.id });
      }),
  );

  it("keeps authoring and restored state available when the database fails", async () => {
    const { view, requestSave } = setup({
      runtime: testRuntime(),
      zoteroReads: stubService<TemplateWorkbenchDeps["zoteroReads"]>(
        "ZoteroReads",
        {
          state: "degraded",
        },
      ),
    });
    await expect(
      view.setState(
        { itemIndexedKey: "0:ABCDEFGH", advanced: true },
        { history: false },
      ),
    ).resolves.toBeUndefined();
    expect(viewState(view).advanced).toBe(true);
    expect(view.registry.get(view.model.unavailable)).toHaveLength(1);
    view.controller.setManifestKey("name", "Offline edit");
    expect(view.getViewData()).toContain("Offline edit");
    expect(requestSave).toHaveBeenCalledOnce();
  });

  it.effect(
    "clears the unavailable citation styles status after recovery",
    () =>
      Effect.gen(function* () {
        let failed = true;
        const { view } = setup({
          runtime: testRuntime(),
          zoteroPref: stubService<TemplateWorkbenchDeps["zoteroPref"]>(
            "ZoteroPref",
            {
              get dataDir() {
                if (failed) throw new Error("Unavailable");
                return "";
              },
            },
          ),
        });
        expect(yield* view.refreshStyles()).toBeUndefined();
        expect(view.registry.get(view.model.unavailable)).toHaveLength(1);
        expect(view.getViewData()).toBe(SOURCE);
        expect(view.registry.get(view.model.styles).list).toEqual([]);
        failed = false;
        yield* view.refreshStyles();
        expect(view.registry.get(view.model.unavailable)).toEqual([]);
      }),
  );

  it("routes the view shortcut to shared history while leaving text inputs their own shortcut", () => {
    const { view } = setup();
    view.controller.setManifestKey("name", "Local");
    const scope = view.scope as unknown as MockScope;
    const undo = scope.handlers.find(
      (handler) => handler.key === "z" && handler.modifiers?.length === 1,
    )!;
    const input = document.createElement("input");
    const typing = new KeyboardEvent("keydown", { key: "z" });
    input.dispatchEvent(typing);
    expect(undo.func(typing)).toBeUndefined();
    expect(view.controller.canUndo).toBe(true);
    expect(undo.func(new KeyboardEvent("keydown", { key: "z" }))).toBe(false);
    expect(view.getViewData()).toBe(SOURCE);
  });

  it("requests the normal save path for an invalid local edit", () => {
    const { view, requestSave } = setup();
    view.controller.dispatch({
      changes: {
        from: 0,
        to: view.controller.state.doc.length,
        insert: "---\nname: [unfinished",
      },
    });
    expect(requestSave).toHaveBeenCalledOnce();
    expect(view.getViewData()).toBe("---\nname: [unfinished");
    expect(view.controller.document).toBeNull();
  });

  it("reconciles external text once, retains the controller, and does not echo a save", () => {
    const { view, requestSave } = setup();
    const controller = view.controller;
    controller.setManifestKey("name", "Local");
    const local = view.getViewData();
    requestSave.mockClear();
    const update = vi.fn();
    controller.subscribe(update);
    view.setViewData(local.replace("A stable note.", "Agent text."), false);
    expect(view.controller).toBe(controller);
    expect(update).toHaveBeenCalledOnce();
    expect(requestSave).not.toHaveBeenCalled();
    controller.undo();
    expect(view.getViewData()).toBe(local);
    expect(requestSave).toHaveBeenCalledOnce();
    controller.undo();
    expect(view.getViewData()).toBe(SOURCE);
  });

  it.each([
    { tab: "annotation", root: "annotation", advanced: false },
    { tab: "name", root: "filename", advanced: false },
    { tab: "note", root: "annotation", advanced: true },
  ] as const)(
    "keeps $tab context when a launch updates only the file and Item (Source: $advanced)",
    async ({ tab, root, advanced }) => {
      const { view } = setup();
      const file = new TFile();
      file.path = "templates/paper.md";
      view.file = file;
      await view.setState(
        { file: file.path, tab, root, advanced },
        { history: false },
      );

      const itemIndexedKey = SAMPLE_ITEM_CHOICES[0]!.id;
      await view.setState(
        { file: file.path, itemIndexedKey },
        { history: false },
      );

      expect(viewState(view)).toMatchObject({
        tab,
        root,
        advanced,
        item: { id: itemIndexedKey },
      });
    },
  );

  it("preserves context for an invalid tab and derives it when a valid tab is restored", async () => {
    const { view } = setup();
    await view.setState(
      { tab: "note", root: "annotation", advanced: true },
      { history: false },
    );
    await view.setState({ tab: "unknown" }, { history: false });
    expect(viewState(view)).toMatchObject({
      tab: "note",
      root: "annotation",
    });

    await view.setState({ tab: "name" }, { history: false });
    expect(viewState(view)).toMatchObject({
      tab: "name",
      root: "filename",
    });
    await view.setState(
      { tab: "note", root: "annotation" },
      { history: false },
    );
    expect(viewState(view)).toMatchObject({
      tab: "note",
      root: "annotation",
    });
  });

  it("restores editor authoring state beside the file path", async () => {
    const { view } = setup();
    const file = new TFile();
    file.path = "templates/paper.md";
    view.file = file;
    const state = {
      file: file.path,
      tab: "annotation",
      root: "annotation",
      advanced: true,
    };
    const result = { history: false };
    await view.setState(state, result);
    expect(result.history).toBe(true);
    result.history = false;
    await view.setState(state, result);
    expect(result.history).toBe(false);
    expect(view.getState()).toEqual({
      file: file.path,
      tab: "annotation",
      advanced: true,
      itemIndexedKey: null,
      annotationId: null,
      variant: "main",
      citationExample: "one-item",
      panels: {
        fields: { pinned: false, hidden: false, width: 320 },
        preview: { shown: false, width: 400, height: 40 },
      },
      preview: {
        mode: "create",
        live: true,
        showMarkdown: false,
        showManaged: false,
      },
    });
  });
  it("labels a built-in annotation sample export as selected paper data", () => {
    const { view } = setup();
    setViewItem(view, { id: "PAPER001g42", title: "Paper" });
    view.change.setRoot("annotation");
    Object.defineProperty(view.workbench, "examples", {
      value: Atom.make({
        current: [],
        example: { id: "builtin", root: { indexedKey: "EXAMP001" } },
      }),
    });
    const menu = new Menu();
    view.onPaneMenu(menu as never, "more-options");
    expect(view.templateDataTarget()).toEqual({
      indexedKey: "PAPER001g42",
      root: "note",
    });
    expect(menuEntries(menu).map((item) => item.title)).toContain(
      "Export selected paper data",
    );
  });

  it("keeps a real selected annotation export on its exact Indexed Key", () => {
    const { view } = setup();
    setViewItem(view, { id: "PAPER001g42", title: "Paper" });
    view.change.setRoot("annotation");
    const annotation = { id: "real", root: { indexedKey: "ANNO0001g42" } };
    Object.defineProperty(view.workbench, "examples", {
      value: Atom.make({ current: [annotation], example: annotation }),
    });
    const menu = new Menu();
    view.onPaneMenu(menu as never, "more-options");
    expect(view.templateDataTarget()).toEqual({
      indexedKey: "ANNO0001g42",
      root: "annotation",
    });
    expect(menuEntries(menu).map((item) => item.title)).toContain(
      "Save template data as JSON",
    );
  });
  it("inserts at the remembered slice selection and returns focus after sidebar use", async () => {
    const { view, leaf, requestSave, setActiveLeaf } = setup();
    document.body.append(view.contentEl);
    try {
      await act(async () => {
        await view.open();
      });
      const editor = EditorView.findFromDOM(
        view.contentEl.querySelector(".cm-editor")!,
      )!;
      await act(() => {
        editor.focus();
        editor.dispatch({ selection: { anchor: 3 } });
      });
      const sidebar = document.createElement("button");
      document.body.append(sidebar);
      await act(() => sidebar.focus());
      expect(editor.hasFocus).toBe(false);
      await act(() => {
        expect(view.insertField("{{ zt.title }}")).toBe(true);
      });
      expect(view.getViewData()).toBe(
        SOURCE.replace("A stable note.", "A s{{ zt.title }}table note."),
      );
      expect(editor.hasFocus).toBe(true);
      expect(setActiveLeaf).toHaveBeenCalledWith(leaf, {
        focus: false,
      });
      expect(requestSave).toHaveBeenCalledOnce();
      await act(() => {
        view.controller.undo();
      });
      expect(view.getViewData()).toBe(SOURCE);
      sidebar.remove();
    } finally {
      await act(async () => {
        await view.close();
      });
      view.contentEl.remove();
    }
  });

  it("inserts a field in the editor's current language", async () => {
    const { view, requestSave } = setup();
    const node = {
      kind: "value",
      path: ["title"],
      key: "title",
      label: "title",
      valueType: "string",
      value: "Paper",
      expandable: false,
    } as const;
    document.body.append(view.contentEl);
    try {
      await act(async () => view.open());
      const editor = EditorView.findFromDOM(
        view.contentEl.querySelector(".cm-editor")!,
      )!;
      await act(() => {
        editor.focus();
        editor.dispatch({ selection: { anchor: 3 } });
      });
      await act(() => {
        view.controller.setManifestKey("language", "eta");
      });
      requestSave.mockClear();
      await act(() => {
        expect(insertNode(view, node)).toBe(true);
      });
      expect(view.getViewData()).toContain("A s<%= zt.title %>table note.");
      expect(requestSave).toHaveBeenCalledOnce();
      await act(() => {
        view.controller.undo();
      });
      expect(view.getViewData()).toContain("A stable note.");
    } finally {
      await act(async () => view.close());
      view.contentEl.remove();
    }
    expect(insertNode(view, node)).toBe(false);
  });

  it("refuses an insertion before the reader places the caret", async () => {
    const { view } = setup();
    document.body.append(view.contentEl);
    try {
      await act(async () => view.open());
      const before = view.getViewData();
      expect(view.registry.get(view.fields.canInsert)).toBe(false);
      await act(() => {
        expect(view.insertField("{{ zt.title }}")).toBe(false);
      });
      expect(view.getViewData()).toBe(before);
    } finally {
      await act(async () => view.close());
      view.contentEl.remove();
    }
  });

  it("offers the Fields panel's insert while the editor takes edits", async () => {
    const { view } = setup();
    document.body.append(view.contentEl);
    try {
      await act(async () => view.open());
      const editor = EditorView.findFromDOM(
        view.contentEl.querySelector(".cm-editor")!,
      )!;
      await act(() => {
        editor.focus();
        editor.dispatch({ selection: { anchor: 3 } });
      });
      const canInsert = () => view.registry.get(view.fields.canInsert);
      expect(canInsert()).toBe(true);
      await act(() => view.controller.setReadOnly(true));
      expect(canInsert()).toBe(false);
      await act(() => view.controller.setReadOnly(false));
      expect(canInsert()).toBe(true);
    } finally {
      await act(async () => view.close());
      view.contentEl.remove();
    }
  });

  it("keeps the caret target mapped when external text moves an unchanged focused slice", async () => {
    const { view } = setup();
    document.body.append(view.contentEl);
    try {
      await act(async () => {
        await view.open();
      });
      const editor = EditorView.findFromDOM(
        view.contentEl.querySelector(".cm-editor")!,
      )!;
      await act(() => {
        editor.focus();
        editor.dispatch({ selection: { anchor: 3 } });
      });
      const external = SOURCE.replace(
        "name: Paper",
        "name: A considerably longer title",
      );
      await act(() => {
        view.setViewData(external, false);
      });
      expect(editor.hasFocus).toBe(true);
      await act(() => {
        view.insertField("{{ zt.title }}");
      });
      expect(view.getViewData()).toBe(
        external.replace("A stable note.", "A s{{ zt.title }}table note."),
      );
    } finally {
      await act(async () => {
        await view.close();
      });
      view.contentEl.remove();
    }
  });
  it("rejects insertion after the remembered filename slice is removed", async () => {
    const { view } = setup();
    view.change.setTab("name");
    document.body.append(view.contentEl);
    try {
      await act(async () => {
        await view.open();
      });
      const editor = EditorView.findFromDOM(
        view.contentEl.querySelector(
          '[role="tabpanel"]:not([hidden]) .cm-editor',
        )!,
      )!;
      await act(() => {
        editor.focus();
        editor.dispatch({ selection: { anchor: 2 } });
      });
      expect(view.insertTarget?.slice).toBe("filename");
      const external = SOURCE.replace("filename: paper\n", "");
      await act(() => {
        view.setViewData(external, false);
      });
      await act(() => {
        expect(view.insertField("{{ zt.title }}")).toBe(false);
      });
      expect(view.getViewData()).toBe(external);
    } finally {
      await act(async () => {
        await view.close();
      });
      view.contentEl.remove();
    }
  });
});

function sharedWorkspace() {
  const setActiveLeaf = vi.fn();
  const listeners = new Set<(file: TFile, source: string) => void>();
  const leaves: WorkspaceLeaf[] = [];
  const read = vi.fn<(file: TFile) => Promise<string>>(async () => SOURCE);
  function on(
    name: "quick-preview",
    callback: (file: TFile, source: string) => unknown,
    ctx?: unknown,
  ): object;
  function on(
    name: string,
    callback: (...data: never[]) => unknown,
    ctx?: unknown,
  ): object;
  function on(
    name: string,
    callback: (...data: never[]) => unknown,
    _ctx?: unknown,
  ): object {
    if (name === "quick-preview")
      listeners.add(callback as (file: TFile, source: string) => void);
    return {};
  }
  const trigger = vi.fn((name: string, file: TFile, source: string) => {
    if (name === "quick-preview")
      for (const listener of listeners) listener(file, source);
  });
  const requestSaveLayout: App["workspace"]["requestSaveLayout"] =
    Object.assign(
      vi.fn(() => requestSaveLayout),
      {
        cancel: () => requestSaveLayout,
        run: () => undefined,
      },
    );
  const app = stubService<App>("App", {
    scope: stubService<App["scope"]>("Scope", {}),
    workspace: stubService<App["workspace"]>("Workspace", {
      requestSaveLayout,
      setActiveLeaf,
      on,
      offref: vi.fn(),
      trigger,
      iterateAllLeaves(callback: (leaf: WorkspaceLeaf) => void) {
        leaves.forEach(callback);
      },
    }),
    ...localStorageStub,
    vault: stubService<App["vault"]>("Vault", { read }),
  });
  const file = new TFile();
  file.path = "profiles/paper.md";
  function editor() {
    const result = setup({ runtime: testRuntime() }, app);
    result.view.file = file;
    result.view.lastSavedData = SOURCE;
    leaves.push(result.leaf);
    return result;
  }
  return { app, file, read, trigger, editor, setActiveLeaf };
}

describe("Profile source exchange", () => {
  it("exchanges one event per edit and keeps controllers, context, selection and history independent", () => {
    const { editor, trigger, setActiveLeaf } = sharedWorkspace();
    const first = editor();
    const second = editor();
    const firstController = first.view.controller;
    const secondController = second.view.controller;
    setViewItem(first.view, { id: "AAAA0001", title: "First" });
    setViewItem(second.view, { id: "BBBB0002", title: "Second" });
    second.view.change.setAdvanced(true);
    const cursor = SOURCE.indexOf("stable") + 2;
    secondController.dispatch({ selection: { anchor: cursor } });
    firstController.setManifestKey("name", "Longer name");
    const edited = SOURCE.replace("name: Paper", "name: Longer name");
    expect(second.view.getViewData()).toBe(edited);
    expect(secondController.state.selection.main.head).toBe(cursor + 6);
    expect(
      trigger.mock.calls.filter(([name]) => name === "quick-preview"),
    ).toHaveLength(1);
    expect(first.requestSave).toHaveBeenCalledTimes(1);
    expect(second.requestSave).not.toHaveBeenCalled();
    expect(second.view.dirty).toBe(true);
    expect(first.view.controller).toBe(firstController);
    expect(second.view.controller).toBe(secondController);
    expect(secondController).not.toBe(firstController);
    expect(viewState(first.view).item?.id).toBe("AAAA0001");
    expect(viewState(second.view).item?.id).toBe("BBBB0002");
    expect(viewState(second.view).advanced).toBe(true);
    expect(viewState(first.view).advanced).toBe(false);
    expect(secondController.undo()).toBe(true);
    expect(first.view.getViewData()).toBe(SOURCE);
    expect(second.view.getViewData()).toBe(SOURCE);
    expect(secondController.redo()).toBe(true);
    expect(first.view.getViewData()).toBe(edited);
    expect(setActiveLeaf).not.toHaveBeenCalled();
  });

  it("accepts invalid native source, ignores same-path foreign identities and equal events", () => {
    const { editor, app, file } = sharedWorkspace();
    const { view, requestSave } = editor();
    const foreign = new TFile();
    foreign.path = file.path;
    app.workspace.trigger("quick-preview", foreign, "unrelated");
    expect(view.getViewData()).toBe(SOURCE);
    app.workspace.trigger("quick-preview", file, "---\nname: [unfinished");
    app.workspace.trigger("quick-preview", file, "---\nname: [unfinished");
    expect(view.controller.document).toBeNull();
    expect(view.getViewData()).toBe("---\nname: [unfinished");
    expect(requestSave).not.toHaveBeenCalled();
    expect(view.controller.undo()).toBe(true);
    expect(view.getViewData()).toBe(SOURCE);
    expect(view.controller.undo()).toBe(false);
  });

  it("initializes from a current peer after the last edit, retaining the native disk baseline", async () => {
    const { editor, read } = sharedWorkspace();
    const first = editor();
    first.view.controller.setManifestKey("name", "Unsaved");
    const second = editor();
    await second.view.loadFileInternal(second.view.file!, true);
    expect(read).toHaveBeenCalledTimes(1);
    expect(second.view.getViewData()).toBe(
      SOURCE.replace("name: Paper", "name: Unsaved"),
    );
    expect(second.view.lastSavedData).toBe(SOURCE);
    expect(second.view.controller.canUndo).toBe(false);
    expect(second.requestSave).not.toHaveBeenCalled();
  });

  it("retains source received during initial disk loading without adding an initial Undo entry", async () => {
    const { editor, read, app, file } = sharedWorkspace();
    const { view } = editor();
    const pending = Promise.withResolvers<string>();
    read.mockReturnValueOnce(pending.promise);
    const loading = view.loadFileInternal(file, true);
    app.workspace.trigger(
      "quick-preview",
      file,
      "Current native Markdown source",
    );
    pending.resolve(SOURCE);
    await loading;
    expect(view.getViewData()).toBe("Current native Markdown source");
    expect(view.lastSavedData).toBe(SOURCE);
    expect(view.controller.canUndo).toBe(false);
  });

  it("rejects a delayed read before baseline mutation after live input and a completed save", async () => {
    const { editor, read, app, file } = sharedWorkspace();
    const { view } = editor();
    const pending = Promise.withResolvers<string>();
    read.mockReturnValueOnce(pending.promise);
    const loading = view.loadFileInternal(file, false);
    const saved = SOURCE.replace("A stable note.", "Current saved note.");
    app.workspace.trigger("quick-preview", file, saved);
    view.lastSavedData = saved;
    view.dirty = false;
    read.mockResolvedValue(saved);
    pending.resolve("Stale disk text");
    await loading;
    expect(read).toHaveBeenCalledTimes(2);
    expect(view.lastSavedData).toBe(saved);
    expect(view.getViewData()).toBe(saved);
    expect(view.controller.undo()).toBe(true);
    expect(view.getViewData()).toBe(SOURCE);
    expect(view.controller.undo()).toBe(false);
  });

  it("does not let an older read supersede a newer read or a rebound file", async () => {
    const { editor, read, file } = sharedWorkspace();
    const { view } = editor();
    const old = Promise.withResolvers<string>();
    read
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce("New disk text");
    const older = view.loadFileInternal(file, false);
    await view.loadFileInternal(file, false);
    old.resolve("Old disk text");
    await older;
    expect(view.getViewData()).toBe("New disk text");
    expect(view.lastSavedData).toBe("New disk text");
    expect(read).toHaveBeenCalledTimes(2);
    const pending = Promise.withResolvers<string>();
    read.mockReturnValueOnce(pending.promise);
    const previousFile = view.loadFileInternal(file, false);
    view.file = new TFile();
    view.setViewData("Other document", true);
    view.lastSavedData = "Other document";
    pending.resolve("Previous document");
    await previousFile;
    expect(view.getViewData()).toBe("Other document");
    expect(view.lastSavedData).toBe("Other document");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("lets native close read the final source and ignores a read that completes after closing", async () => {
    const { editor, read, file } = sharedWorkspace();
    const { view } = editor();
    const pending = Promise.withResolvers<string>();
    read.mockReturnValueOnce(pending.promise);
    const loading = view.loadFileInternal(file, false);
    view.controller.setManifestKey("name", "Final edit");
    let closingSource = "";
    using _viewClose = vi
      .spyOn(
        MockTextFileView.prototype as unknown as { onClose(): Promise<void> },
        "onClose",
      )
      .mockImplementation(async () => {
        closingSource = view.getViewData();
      });
    await view.close();
    pending.resolve("Old file");
    await loading;
    expect(closingSource).toBe(
      SOURCE.replace("name: Paper", "name: Final edit"),
    );
    expect(view.lastSavedData).toBe(SOURCE);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("clears a view without publishing empty source into its peers", () => {
    const { editor, trigger } = sharedWorkspace();
    const first = editor();
    const second = editor();
    first.view.clear();
    expect(first.view.getViewData()).toBe("");
    expect(second.view.getViewData()).toBe(SOURCE);
    expect(
      trigger.mock.calls.filter(([name]) => name === "quick-preview"),
    ).toHaveLength(0);
  });
});

it("recreates persisted editor choices and restores namespaced presentation after mount without focus or layout writes", async () => {
  await using cleanup = new AsyncDisposableStack();
  const original = setup();
  cleanup.defer(() => act(async () => original.view.close()));
  document.body.append(original.view.contentEl);
  cleanup.defer(() => original.view.contentEl.remove());
  await act(async () => original.view.open());
  await act(async () => original.view.change.setAdvanced(true));
  const editor = EditorView.findFromDOM(
    original.view.contentEl.querySelector<HTMLElement>(".cm-editor")!,
  )!;
  const scroll = original.view.contentEl.querySelector<HTMLElement>(
    "[data-workbench-scroll=advanced]",
  )!;
  await act(async () => {
    editor.dispatch({ selection: { anchor: 25, head: 7 } });
    scroll.scrollTop = 43;
    scroll.dispatchEvent(new Event("scroll"));
  });
  const persisted = original.view.getState();
  const ephemeral = original.view.getEphemeralState();
  expect(ephemeral).not.toHaveProperty("cursor");
  expect(ephemeral).not.toHaveProperty("scroll");
  expect(persisted).not.toHaveProperty("presentation");
  expect(persisted).not.toHaveProperty("root");
  const restored = setup();
  cleanup.defer(() => act(async () => restored.view.close()));
  document.body.append(restored.view.contentEl);
  cleanup.defer(() => restored.view.contentEl.remove());
  const typing = document.createElement("input");
  document.body.append(typing);
  cleanup.defer(() => typing.remove());
  typing.focus();
  await act(async () => restored.view.setState(persisted, { history: false }));
  restored.view.setEphemeralState(ephemeral);
  await act(async () => restored.view.open());
  const restoredEditor = EditorView.findFromDOM(
    restored.view.contentEl.querySelector<HTMLElement>(".cm-editor")!,
  )!;
  expect(restoredEditor.state.selection.main.anchor).toBe(25);
  expect(restoredEditor.state.selection.main.head).toBe(7);
  expect(
    restored.view.contentEl.querySelector<HTMLElement>(
      "[data-workbench-scroll=advanced]",
    )!.scrollTop,
  ).toBe(43);
  expect(document.activeElement).toBe(typing);
  expect(restored.view.getState()).toEqual(persisted);
  const saves = vi.mocked(restored.app.workspace.requestSaveLayout);
  saves.mockClear();
  await act(async () => {
    restoredEditor.dispatch({ selection: { anchor: 5 } });
    restored.view.contentEl
      .querySelector<HTMLElement>("[data-workbench-scroll=advanced]")!
      .dispatchEvent(new Event("scroll"));
  });
  expect(saves).not.toHaveBeenCalled();
  expect(restored.view.getState()).toEqual(persisted);
});

it("clamps stale restored ranges, ignores removed Properties, and discards a different Item's presentation", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { view } = setup();
  cleanup.defer(() => act(async () => view.close()));
  await act(async () => {
    await view.open();
    view.change.setAdvanced(true);
  });
  const saved = view.getEphemeralState() as {
    zotlitTemplateWorkbench: Record<string, unknown>;
  };
  saved.zotlitTemplateWorkbench.selection = {
    slice: "advanced",
    range: { from: -8, to: 99999 },
  };
  saved.zotlitTemplateWorkbench.selected = 55;
  await act(async () => view.setEphemeralState(saved));
  const editor = EditorView.findFromDOM(
    view.contentEl.querySelector<HTMLElement>(".cm-editor")!,
  )!;
  expect(editor.state.selection.main.from).toBe(0);
  expect(editor.state.selection.main.to).toBe(SOURCE.length);
  expect(viewState(view).presentation.selected).toBeNull();
  await act(async () => setViewItem(view, { id: "OTHER001", title: "Other" }));
  await act(async () => editor.dispatch({ selection: { anchor: 3 } }));
  await act(async () => view.setEphemeralState(saved));
  expect(editor.state.selection.main.head).toBe(3);
});

it("unloads and saves a named Profile before restoring a file-free built-in descriptor", async () => {
  await using cleanup = new AsyncDisposableStack();
  const builtin = SOURCE.replace("id: paper", "id: default").replace(
    "A stable note.",
    "Built-in note.",
  );
  const { view, app } = setup({
    runtime: testRuntime(),
    profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
      "Profile",
      {
        getBuiltInSource: Effect.succeed(builtin),
      },
    ),
  });
  cleanup.defer(() => act(async () => view.close()));
  const file = new TFile();
  file.path = "templates/paper.md";
  view.file = file;
  const writes: { file: TFile | null; source: string }[] = [];
  const save = vi.spyOn(view, "save").mockImplementation(async () => {
    writes.push({ file: view.file, source: view.getViewData() });
  });
  cleanup.defer(() => save.mockRestore());
  const publish = vi.spyOn(app.workspace, "trigger");
  cleanup.defer(() => publish.mockRestore());
  await act(async () =>
    view.setState(
      { defaultDraft: true, tab: "match", advanced: false },
      { history: false },
    ),
  );
  expect(writes).toEqual([{ file, source: SOURCE }]);
  expect(view.file).toBeNull();
  expect(view.getState()).toEqual({
    file: null,
    defaultDraft: true,
    tab: "note",
    advanced: false,
    itemIndexedKey: null,
    annotationId: null,
    variant: "main",
    citationExample: "one-item",
    panels: {
      fields: { pinned: false, hidden: false, width: 320 },
      preview: { shown: false, width: 400, height: 40 },
    },
    preview: {
      mode: "create",
      live: true,
      showMarkdown: false,
      showManaged: false,
    },
  });
  expect(view.controller.readOnly).toBe(true);
  expect(view.getViewData()).toBe(builtin);
  expect(publish).not.toHaveBeenCalledWith("quick-preview", file, builtin);
});

describe("the Template Document kind picks the tabs and the tab title", () => {
  const CITATION_SOURCE = `---
language: liquid
---
{% if zt.variant == "alt" %}{{ zt.citations | pandoc_cite: "prefer-author-in-text" }}{% else %}{{ zt.citations | pandoc_cite }}{% endif %}
`;

  const PARTIAL_SOURCE = `---
language: liquid
---
{{ zt.authors | join: ", " }}
`;

  function openKind(path: string, source: string) {
    const harness = setup({
      runtime: testRuntime(),
      templates: stubService<TemplateWorkbenchDeps["templates"]>("Templates", {
        "compile-status-changed": Stream.empty,
        loaded: false,
        materializeCitationTemplate: vi.fn(),
      }),
    });
    const file = new TFile();
    file.path = path;
    harness.view.file = file;
    harness.view.setViewData(source, true);
    return harness;
  }

  const tabLabels = (view: TemplateWorkbenchView) =>
    [...view.contentEl.querySelectorAll('[role="tab"]')].map(
      (tab) => tab.textContent,
    );

  const sourceAction = (view: TemplateWorkbenchView) =>
    (view as unknown as { actions: HTMLElement[] }).actions.find(
      (action) => action.getAttribute("aria-label") === m.workbench_advanced(),
    )!;

  it("opens the Citation Template on a lone Citation tab titled Citation text", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = openKind("templates/zotlit-citation.md", CITATION_SOURCE);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());

    expect(view.getDisplayText()).toBe(m.template_workbench_title_citation());
    expect(tabLabels(view)).toEqual([m.workbench_tab_citation()]);
    expect(viewState(view)).toMatchObject({
      tab: "citation",
      root: "citation",
      advanced: false,
    });
    expect(sourceAction(view).style.display).toBe("none");
  });

  it("names the Citation example set in the item row as an example", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = openKind("templates/zotlit-citation.md", CITATION_SOURCE);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    const row = view.contentEl.querySelector("[data-workbench-item-row]");
    expect(row?.textContent).toContain(
      m.workbench_example_title({
        name: m.workbench_citation_example_one_item(),
      }),
    );
  });

  it("reveals a Citation Template problem in the one editor it opens with", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = openKind("templates/zotlit-citation.md", CITATION_SOURCE);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());

    await act(async () => view.revealSlice("advanced"));

    expect(viewState(view)).toMatchObject({
      tab: "citation",
      root: "citation",
      advanced: false,
    });
    expect(tabLabels(view)).toEqual([m.workbench_tab_citation()]);
    expect(view.contentEl.querySelector(".cm-editor")).not.toBeNull();
  });

  it("explains a document problem with no preview companion, and keeps the source in place", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    document.body.append(view.contentEl);
    cleanup.defer(() => view.contentEl.remove());
    await act(async () => view.open());
    await act(async () =>
      view.setViewData(SOURCE.replace("--- zotlit:annotation ---", ""), false),
    );

    const area = view.contentEl.querySelector<HTMLElement>(
      '[data-part="problems"]',
    )!;
    const editor = EditorView.findFromDOM(
      view.contentEl.querySelector(".cm-editor")!,
    )!;
    expect(area.textContent).toContain(
      m.workbench_problem_missing_annotation_section(),
    );
    expect(area.textContent).not.toContain(
      m.workbench_problem_missing_annotation_section_recovery(),
    );

    const show = [...area.querySelectorAll("button")].find(
      (button) =>
        button.getAttribute("aria-label") === m.workbench_problem_show(),
    )!;
    await act(async () => show.click());
    expect(area.textContent).toContain(m.workbench_annotation_label());
    expect(area.textContent).toContain(
      m.workbench_problem_missing_annotation_section_recovery(),
    );
    expect(area.querySelector<HTMLDetailsElement>("details")?.open).toBe(false);

    const collapse = [...area.querySelectorAll("button")].find(
      (button) =>
        button.getAttribute("aria-label") === m.workbench_problems_return(),
    )!;
    await act(async () => collapse.click());
    expect(area.textContent).not.toContain(
      m.workbench_problem_missing_annotation_section_recovery(),
    );
    expect(view.contentEl.querySelector(".cm-editor")).not.toBeNull();
    expect(editor.contentDOM).toBe(document.activeElement);
  });

  it("returns the reader to the place in the source the reading left", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    document.body.append(view.contentEl);
    cleanup.defer(() => view.contentEl.remove());
    await act(async () => view.open());
    await act(async () =>
      view.setViewData(SOURCE.replace("--- zotlit:annotation ---", ""), false),
    );

    const editor = EditorView.findFromDOM(
      view.contentEl.querySelector(".cm-editor")!,
    )!;
    await act(async () => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 4 } });
    });
    const left = view.insertTarget!;
    const caret = view.controller.sliceRange(left.slice).from + 4;
    expect(left.range).toMatchObject({ from: caret, to: caret });

    const area = view.contentEl.querySelector<HTMLElement>(
      '[data-part="problems"]',
    )!;
    const press = (label: string) =>
      act(async () =>
        [...area.querySelectorAll("button")]
          .find(
            (button) =>
              (button.getAttribute("aria-label") ?? button.textContent) ===
              label,
          )!
          .click(),
      );
    await press(m.workbench_problem_show());
    expect(area.dataset.state).toBe("open");

    await press(m.workbench_problems_return());
    expect(area.dataset.state).toBe("compact");
    expect(viewState(view).presentation.reveal).toMatchObject({
      from: caret,
      to: caret,
      slice: left.slice,
    });
    expect(editor.state.selection.main.head).toBe(4);
    expect(editor.contentDOM).toBe(document.activeElement);
  });

  it("reclaims the reading space and opens the Annotation tab for a missing section", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    document.body.append(view.contentEl);
    cleanup.defer(() => view.contentEl.remove());
    await act(async () => view.open());
    await act(async () =>
      view.setViewData(SOURCE.replace("--- zotlit:annotation ---", ""), false),
    );

    const area = view.contentEl.querySelector<HTMLElement>(
      '[data-part="problems"]',
    )!;
    const press = (selector: string) =>
      act(async () =>
        view.contentEl.querySelector<HTMLElement>(selector)!.click(),
      );
    await press('[data-part="problems-toggle"]');
    expect(area.dataset.state).toBe("open");

    await press('[data-part="problems-open"]');
    expect(area.dataset.state).toBe("compact");
    expect(viewState(view)).toMatchObject({
      advanced: false,
      tab: "annotation",
      root: "annotation",
    });
    expect(
      view.contentEl.querySelector('[data-part="section-bar"]'),
    ).not.toBeNull();
  });

  it("keeps a Profile document on its six tabs, titled by its name", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = openKind("templates/zotlit-profile.paper.md", SOURCE);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());

    expect(view.getDisplayText()).toBe(
      m.template_workbench_title_profile({ label: "Paper" }),
    );
    expect(tabLabels(view)).toEqual([
      m.workbench_tab_note(),
      m.workbench_tab_properties(),
      m.workbench_tab_annotation(),
      m.workbench_tab_name_and_folder(),
      m.workbench_tab_match(),
      m.workbench_tab_profile(),
    ]);
    expect(sourceAction(view).style.display).not.toBe("none");
  });

  it("returns a leaf that held the Citation Template to the Profile tabs", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = openKind("templates/zotlit-citation.md", CITATION_SOURCE);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    expect(viewState(view)).toMatchObject({
      tab: "citation",
      root: "citation",
    });

    const profile = new TFile();
    profile.path = "templates/zotlit-profile.paper.md";
    await act(async () => {
      view.file = profile;
      view.setViewData(SOURCE, true);
    });

    expect(viewState(view)).toMatchObject({ tab: "note", root: "note" });
    expect(tabLabels(view)).toEqual([
      m.workbench_tab_note(),
      m.workbench_tab_properties(),
      m.workbench_tab_annotation(),
      m.workbench_tab_name_and_folder(),
      m.workbench_tab_match(),
      m.workbench_tab_profile(),
    ]);
    expect(
      view.contentEl.querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent,
    ).toBe(m.workbench_tab_note());
  });

  it("offers Customize citation text on every kind, and the language switch on the Citation Template", async () => {
    await using cleanup = new AsyncDisposableStack();
    const profile = openKind("templates/zotlit-profile.paper.md", SOURCE);
    cleanup.defer(() => act(async () => profile.view.close()));
    const citation = openKind("templates/zotlit-citation.md", CITATION_SOURCE);
    cleanup.defer(() => act(async () => citation.view.close()));

    const titles = (view: TemplateWorkbenchView) => {
      const menu = new Menu();
      view.onPaneMenu(menu as never, "more-options");
      return menuEntries(menu).map((item) => item.title);
    };
    expect(titles(profile.view)).toContain(
      m.command_customize_citation_text_name(),
    );
    expect(titles(profile.view)).not.toContain(
      m.template_workbench_open_layout(),
    );
    expect(titles(profile.view)).not.toContain(
      m.template_workbench_change_language(),
    );
    expect(titles(citation.view)).toContain(
      m.command_customize_citation_text_name(),
    );
    expect(titles(citation.view)).toContain(
      m.template_workbench_change_language(),
    );
    expect(titles(citation.view)).not.toContain(
      m.workbench_choose_annotation(),
    );
  });

  it("lists the vault's partials in the pane menu and ends with New partial", () => {
    const { view } = setup({
      runtime: testRuntime(),
      templates: stubService<TemplateWorkbenchDeps["templates"]>("Templates", {
        "compile-status-changed": Stream.empty,
        loaded: true,
        getPartialNames: () => ["authors", "venue-line"],
        getPartialDocuments: () => [
          {
            name: "authors",
            path: "templates/zotlit-partial.authors.md",
            language: "liquid",
          },
          {
            name: "venue-line",
            path: "templates/zotlit-partial.venue-line.md",
            language: "liquid",
          },
        ],
      }),
    });
    const menu = new Menu();
    view.onPaneMenu(menu as never, "more-options");

    const partials = menu.items.find(
      (item) => item.title === m.template_workbench_partials(),
    )!;
    expect(partials.submenu?.items.map((item) => item.title)).toEqual([
      "authors",
      "venue-line",
      m.workbench_partial_new(),
    ]);
  });

  it.effect(
    "reports the partials a shared Profile still carries, and unpacks them",
    () =>
      Effect.gen(function* () {
        const bundled = SOURCE.replace(
          "filename: paper",
          [
            "filename: paper",
            "partials:",
            "  - name: authors",
            "    language: liquid",
            "    source: Authors",
            "  - name: venue-line",
            "    language: liquid",
            "    source: Venue",
          ].join("\n"),
        );
        const unpacked: string[] = [];
        const { view } = setup({
          runtime: testRuntime(),
          templates: stubService<TemplateWorkbenchDeps["templates"]>(
            "Templates",
            {
              "compile-status-changed": Stream.empty,
              loaded: true,
              getPartialNames: () => [],
              getPartialDocuments: () => [],
              planPartialUnpack: (
                partials: readonly { name: string; source: string }[],
              ) =>
                partials.map(({ name, source }) => ({
                  name,
                  verdict: name === "venue-line" ? "conflict" : "write",
                  document: source,
                })),
              unpackPartials: async (
                plan: readonly { name: string; verdict: string }[],
              ) => {
                unpacked.push(...plan.map(({ name }) => name));
                const written = plan
                  .filter(({ verdict }) => verdict === "write")
                  .map(({ name }) => name);
                return {
                  written,
                  kept: ["venue-line"],
                  dropped: plan.map(({ name }) => name),
                  refused: [],
                  otherCase: [],
                };
              },
            },
          ),
        });
        view.setViewData(bundled, true);
        expect(view.controller.problems[0]).toMatchObject({
          code: "bundled-partial",
          params: { names: "authors, venue-line" },
        });

        const menu = new Menu();
        view.onPaneMenu(menu as never, "more-options");
        const partials = menu.items.find(
          (item) => item.title === m.template_workbench_partials(),
        )!;
        expect(partials.submenu?.items.map((item) => item.title)).toEqual([
          m.workbench_partial_new(),
          m.workbench_problem_bundled_partial_unpack(),
        ]);

        yield* view.unpackBundledPartials();
        expect(unpacked).toEqual(["authors", "venue-line"]);
        expect(view.getViewData()).not.toContain("partials:");
        expect(view.getViewData()).toContain("filename: paper");
        expect(view.controller.problems).toEqual([]);

        const repaired = new Menu();
        view.onPaneMenu(repaired as never, "more-options");
        expect(
          repaired.items
            .find((item) => item.title === m.template_workbench_partials())!
            .submenu?.items.map((item) => item.title),
        ).toEqual([m.workbench_partial_new()]);
      }),
  );

  it.effect.each([true, false])(
    "restores the built-in Default once the reader confirms: %s",
    (confirmed) =>
      Effect.gen(function* () {
        using _answer = answerConfirmation(confirmed);
        const restoreDefault = vi.fn(() => Effect.void);
        const { view, leaf } = setup({
          runtime: testRuntime(),
          profile: stubService<NonNullable<TemplateWorkbenchDeps["profile"]>>(
            "Profile",
            {
              restoreDefault: Effect.suspend(restoreDefault),
              getSource: () => Effect.succeed("Built-in Default"),
            },
          ),
        });

        const setViewState = vi.spyOn(leaf, "setViewState");

        yield* view.restoreDefault();

        expect(restoreDefault).toHaveBeenCalledTimes(confirmed ? 1 : 0);
        expect(setViewState).toHaveBeenCalledTimes(confirmed ? 1 : 0);
        expect(view.isDefaultDraft).toBe(confirmed);
        expect(view.getViewData()).toBe(
          confirmed ? "Built-in Default" : SOURCE,
        );
      }),
  );

  it("names each kind of unpacked partial in a notice of its own", () => {
    expect(
      unpackedPartialNotices({
        written: ["authors", "title"],
        kept: ["venue-line"],
        otherCase: [],
        refused: ["pages"],
      }),
    ).toEqual([
      m.notice_partials_unpacked({ names: "authors, title" }),
      m.notice_partials_kept({ names: "venue-line" }),
      m.notice_partials_refused({ names: "pages" }),
    ]);
  });

  it("names no partial while the template service is still scanning the folder", () => {
    const { view } = setup({
      runtime: testRuntime(),
      templates: stubService<TemplateWorkbenchDeps["templates"]>("Templates", {
        "compile-status-changed": Stream.empty,
        loaded: false,
        getPartialNames: () => {
          throw new Error(
            "TemplateService.getPartialNames(): service is not ready",
          );
        },
        getPartialDocuments: () => [],
      }),
    });

    expect(view.partialNames).toEqual([]);
  });

  it("writes an Explorer field into the Citation Template's one editor", async () => {
    const { view } = openKind("templates/zotlit-citation.md", CITATION_SOURCE);
    await using cleanup = new AsyncDisposableStack();
    document.body.append(view.contentEl);
    cleanup.defer(() => view.contentEl.remove());
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    const editor = EditorView.findFromDOM(
      view.contentEl.querySelector(".cm-editor")!,
    )!;
    await act(() => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 0 } });
    });
    await act(() => {
      expect(
        insertNode(view, {
          kind: "value",
          path: ["variant"],
          key: "variant",
          label: "variant",
          valueType: "string",
          value: "main",
          expandable: false,
        }),
      ).toBe(true);
    });
    expect(view.getViewData()).toBe(
      CITATION_SOURCE.replace("{% if", "{{ zt.variant }}{% if"),
    );
  });

  it("opens a Shared Partial on a lone Partial tab titled by its name", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = openKind(
      "templates/zotlit-partial.authors.md",
      PARTIAL_SOURCE,
    );
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());

    expect(view.getDisplayText()).toBe(
      m.template_workbench_title_partial({ name: "authors" }),
    );
    expect(tabLabels(view)).toEqual([m.workbench_tab_partial()]);
    expect(viewState(view)).toMatchObject({
      tab: "partial",
      root: "note",
      advanced: false,
    });
    expect(view.partialContext).toBe("note");
    expect(sourceAction(view).style.display).toBe("none");
  });

  it("offers the language switch and the annotation chooser on a partial", () => {
    const { view } = openKind(
      "templates/zotlit-partial.authors.md",
      PARTIAL_SOURCE,
    );
    const menu = new Menu();
    view.onPaneMenu(menu as never, "more-options");
    const titles = menuEntries(menu).map((item) => item.title);

    expect(titles).toContain(m.template_workbench_change_language());
    expect(titles).toContain(m.workbench_choose_annotation());
  });

  it("follows a chosen caller with the completion root and the saved state", async () => {
    const { view } = openKind(
      "templates/zotlit-partial.authors.md",
      PARTIAL_SOURCE,
    );
    expect(view.controller.templateRegions[0]!.root).toBe("note");

    await act(async () =>
      view.setPartialSelection({ context: "annotation", profile: "reading1" }),
    );

    expect(viewState(view).root).toBe("annotation");
    expect(view.controller.templateRegions[0]!.root).toBe("annotation");
    expect(view.partialProfile).toBe("reading1");
    const saved = view.getState();
    expect(saved).toMatchObject({
      partialContext: "annotation",
      partialProfile: "reading1",
    });

    const reopened = openKind(
      "templates/zotlit-partial.authors.md",
      PARTIAL_SOURCE,
    );
    await act(async () =>
      reopened.view.setState(
        { ...saved, file: "templates/zotlit-partial.authors.md" },
        { history: false },
      ),
    );
    expect(reopened.view.partialContext).toBe("annotation");
    expect(reopened.view.partialProfile).toBe("reading1");
    expect(reopened.view.controller.templateRegions[0]!.root).toBe(
      "annotation",
    );
  });

  it("shows the caller again when the partial is reopened in a new leaf", async () => {
    const first = openKind(
      "templates/zotlit-partial.authors.md",
      PARTIAL_SOURCE,
    );
    await act(async () =>
      first.view.setPartialSelection({
        context: "citation",
        profile: "reading1",
      }),
    );
    await act(async () => first.view.close());

    const reopened = openKind(
      "templates/zotlit-partial.authors.md",
      PARTIAL_SOURCE,
    );
    await act(async () =>
      reopened.view.setState(
        { file: "templates/zotlit-partial.authors.md" },
        { history: false },
      ),
    );

    expect(reopened.view.partialContext).toBe("citation");
    expect(reopened.view.partialProfile).toBe("reading1");
    expect(reopened.view.getState()).toMatchObject({
      partialContext: "citation",
      partialProfile: "reading1",
    });
  });

  it("opens another partial on the default caller, not the last one's", async () => {
    const { view } = openKind(
      "templates/zotlit-partial.authors.md",
      PARTIAL_SOURCE,
    );
    await act(async () =>
      view.setPartialSelection({ context: "annotation", profile: "reading1" }),
    );

    const other = new TFile();
    other.path = "templates/zotlit-partial.venue.md";
    await act(async () => {
      view.file = other;
      view.setViewData(PARTIAL_SOURCE, true);
    });

    expect(view.partialContext).toBe("note");
    expect(view.partialProfile).toBeNull();
    expect(view.controller.templateRegions[0]!.root).toBe("note");
    expect(view.getState()).toMatchObject({
      partialContext: "note",
      partialProfile: null,
    });
  });

  it("returns a leaf that held a partial to the Profile tabs", async () => {
    const { view } = openKind(
      "templates/zotlit-partial.authors.md",
      PARTIAL_SOURCE,
    );
    await act(async () =>
      view.setPartialSelection({ context: "citation", profile: null }),
    );

    const profile = new TFile();
    profile.path = "templates/zotlit-profile.paper.md";
    await act(async () => {
      view.file = profile;
      view.setViewData(SOURCE, true);
    });

    expect(viewState(view)).toMatchObject({ tab: "note", root: "note" });
  });

  it("switches the rendering language on the manifest key alone", () => {
    const { view } = openKind("templates/zotlit-citation.md", CITATION_SOURCE);
    const menu = new Menu();
    view.onPaneMenu(menu as never, "more-options");
    const language = menuEntries(menu).find(
      (item) => item.title === m.template_workbench_change_language(),
    )!;
    language
      .submenu!.items.find(
        (item) => item.title === m.workbench_name_language_eta(),
      )!
      .click();

    expect(view.getViewData()).toBe(
      CITATION_SOURCE.replace("language: liquid", "language: eta"),
    );
    expect(view.controller.plainDocument?.manifest.language).toBe("eta");
  });
});

describe("Extract to partial", () => {
  const EXTRACT_SOURCE = `---
id: paper
name: Paper
version: 1.0.0
contract: 2
language: liquid
filename: paper
---
{{ zt.authors }}
{{ zt.publicationTitle }}
{{ zt.date }}
--- zotlit:annotation ---
An annotation.
`;

  const SELECTION =
    "{{ zt.authors }}\n{{ zt.publicationTitle }}\n{{ zt.date }}";

  const CALL = '{% render "authors" with zt as zt %}';

  const MENU_TITLES = [
    m.template_workbench_cut(),
    m.template_workbench_copy(),
    m.template_workbench_paste(),
    m.template_workbench_extract_partial(),
  ];

  async function openProfile(
    language: "liquid" | "eta",
    source = EXTRACT_SOURCE,
  ) {
    const opens = workbenchOpens();
    const createPartial = vi.fn<
      TemplateWorkbenchDeps["templates"]["createPartial"]
    >(async (name) =>
      Object.assign(new TFile(), {
        path: `templates/zotlit-partial.${name}.md`,
      }),
    );
    const harness = setup(
      {
        runtime: testRuntime(),
        templates: stubService<TemplateWorkbenchDeps["templates"]>(
          "Templates",
          {
            loaded: true,
            "compile-status-changed": Stream.empty,
            getPartialNames: () => [],
            getPartialDocuments: () => [],
            createPartial,
          },
        ),
      },
      undefined,
      opens.workspace,
    );
    harness.view.setViewData(
      language === "eta"
        ? source.replace("language: liquid", "language: eta")
        : source,
      true,
    );
    document.body.append(harness.view.contentEl);
    await act(async () => harness.view.open());
    const editor = EditorView.findFromDOM(
      harness.view.contentEl.querySelector(".cm-editor")!,
    )!;
    return { ...harness, editor, opens, createPartial };
  }

  const openedPartial = (
    view: TemplateWorkbenchView,
    opens: ReturnType<typeof workbenchOpens>,
  ) =>
    vi.waitFor(() => {
      expect(opens.opened).toHaveLength(1);
      const [{ from, ...open }] = opens.opened as [
        (typeof opens.opened)[number],
      ];
      expect(from).toBe(view.leaf);
      expect(open).toEqual({
        place: "split",
        type: TEMPLATE_WORKBENCH_VIEW_TYPE,
        state: { file: "templates/zotlit-partial.authors.md" },
      });
    });

  function rightClick(editor: EditorView): Menu | null {
    const opened = Menu.instances.length;
    editor.contentDOM.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    return Menu.instances[opened] ?? null;
  }

  async function extract(editor: EditorView, head: number) {
    await act(() => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 0, head } });
    });
    const menu = rightClick(editor);
    expect(menu?.items.map((item) => item.title)).toEqual(MENU_TITLES);
    await act(() => {
      menu!.items.at(-1)!.click();
    });
  }

  it("keeps the document and selection when the partial prompt is cancelled", async () => {
    await using cleanup = new AsyncDisposableStack();
    const prompts = cleanup.use(partialPrompts());
    const { view, editor, opens, createPartial } = await openProfile("liquid");
    cleanup.defer(() => act(async () => view.close()));
    cleanup.defer(() => view.contentEl.remove());

    await extract(editor, SELECTION.length);
    const prompt = await prompts.next();
    await act(async () => answerPartialPrompt(prompt, null));

    expect(prompts.opened).toBe(1);
    expect(createPartial).not.toHaveBeenCalled();
    expect(opens.opened).toEqual([]);
    expect(view.getViewData()).toBe(EXTRACT_SOURCE);
    expect(editor.state.selection.main.anchor).toBe(0);
    expect(editor.state.selection.main.head).toBe(SELECTION.length);
  });

  it("leaves a Liquid render tag over the three lines it moved out", async () => {
    await using cleanup = new AsyncDisposableStack();
    const prompts = cleanup.use(partialPrompts());
    const { view, editor, opens, createPartial } = await openProfile("liquid");
    cleanup.defer(() => act(async () => view.close()));
    cleanup.defer(() => view.contentEl.remove());

    await extract(editor, SELECTION.length);
    answerPartialPrompt(await prompts.next(), "authors");
    await openedPartial(view, opens);

    expect(createPartial).toHaveBeenCalledExactlyOnceWith("authors", {
      source: SELECTION,
      language: "liquid",
    });
    await vi.waitFor(() =>
      expect(view.getViewData()).toBe(EXTRACT_SOURCE.replace(SELECTION, CALL)),
    );
  });

  it("keeps a selection that opens with a rule out of the manifest", async () => {
    await using cleanup = new AsyncDisposableStack();
    const prompts = cleanup.use(partialPrompts());
    const ruled = `---\n${SELECTION}`;
    const { view, editor, opens, createPartial } = await openProfile(
      "liquid",
      EXTRACT_SOURCE.replace(SELECTION, ruled),
    );
    cleanup.defer(() => act(async () => view.close()));
    cleanup.defer(() => view.contentEl.remove());

    await extract(editor, ruled.length);
    answerPartialPrompt(await prompts.next(), "authors");
    await openedPartial(view, opens);

    const options = createPartial.mock.lastCall![1]!;
    expect(options).toEqual({ source: ruled, language: "liquid" });
    expect(
      parsePlainTemplateDocument(
        formatPlainTemplateDocument(options.source!, options.language!),
      ).source,
    ).toBe(ruled);
  });

  it("writes an Eta include and asks the create flow for an Eta partial", async () => {
    await using cleanup = new AsyncDisposableStack();
    const prompts = cleanup.use(partialPrompts());
    const { view, editor, opens, createPartial } = await openProfile("eta");
    cleanup.defer(() => act(async () => view.close()));
    cleanup.defer(() => view.contentEl.remove());

    await extract(editor, SELECTION.length);
    answerPartialPrompt(await prompts.next(), "authors");
    await openedPartial(view, opens);

    expect(createPartial).toHaveBeenCalledExactlyOnceWith("authors", {
      source: SELECTION,
      language: "eta",
    });
    await vi.waitFor(() =>
      expect(view.getViewData()).toBe(
        EXTRACT_SOURCE.replace("language: liquid", "language: eta").replace(
          SELECTION,
          '<%~ include("authors", zt) %>',
        ),
      ),
    );
  });

  it("keeps the keystrokes around it out of its undo step", async () => {
    await using cleanup = new AsyncDisposableStack();
    const prompts = cleanup.use(partialPrompts());
    const { view, editor, opens } = await openProfile("liquid");
    cleanup.defer(() => act(async () => view.close()));
    cleanup.defer(() => view.contentEl.remove());
    const type = (from: number, insert: string) =>
      act(() => {
        editor.focus();
        editor.dispatch({ changes: { from, insert }, userEvent: "input.type" });
      });
    await type(SELECTION.length, " · 2020");

    await extract(editor, SELECTION.length);
    answerPartialPrompt(await prompts.next(), "authors");
    await openedPartial(view, opens);
    await vi.waitFor(() =>
      expect(view.getViewData()).toBe(
        EXTRACT_SOURCE.replace(SELECTION, `${CALL} · 2020`),
      ),
    );
    await type(CALL.length, "!");
    await act(() => {
      view.controller.undo();
    });

    expect(view.getViewData()).toBe(
      EXTRACT_SOURCE.replace(SELECTION, `${CALL} · 2020`),
    );
    await act(() => {
      view.controller.undo();
    });
    expect(view.getViewData()).toBe(
      EXTRACT_SOURCE.replace(SELECTION, `${SELECTION} · 2020`),
    );
  });

  it("keeps a changed template rather than writing the call", async () => {
    await using cleanup = new AsyncDisposableStack();
    const prompts = cleanup.use(partialPrompts());
    const { view, editor, opens } = await openProfile("liquid");
    cleanup.defer(() => act(async () => view.close()));
    cleanup.defer(() => view.contentEl.remove());
    await act(() => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 0, head: SELECTION.length } });
    });
    await act(() => {
      rightClick(editor)!.items.at(-1)!.click();
    });
    const prompt = await prompts.next();

    await act(() => {
      editor.dispatch({
        changes: { from: SELECTION.length, insert: " · 2020" },
        userEvent: "input.type",
      });
    });
    await act(async () => {
      answerPartialPrompt(prompt, "authors");
      await openedPartial(view, opens);
    });

    expect(view.getViewData()).toBe(
      EXTRACT_SOURCE.replace(SELECTION, `${SELECTION} · 2020`),
    );
  });

  it("cuts the selection out to the clipboard", async () => {
    await using cleanup = new AsyncDisposableStack();
    const prompts = cleanup.use(partialPrompts());
    const writeText = vi.fn(async () => {});
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    cleanup.defer(() => {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    });
    const { view, editor } = await openProfile("liquid");
    cleanup.defer(() => act(async () => view.close()));
    cleanup.defer(() => view.contentEl.remove());
    await act(() => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 0, head: SELECTION.length } });
    });

    const menu = rightClick(editor);
    expect(menu?.items.map((item) => item.title)).toEqual(MENU_TITLES);
    await act(() => {
      menu!.items[0]!.click();
    });

    expect(writeText).toHaveBeenCalledExactlyOnceWith(SELECTION);
    await vi.waitFor(() =>
      expect(view.getViewData()).toBe(EXTRACT_SOURCE.replace(SELECTION, "")),
    );
    expect(prompts.opened).toBe(0);
  });

  it("offers no action over an empty selection", async () => {
    await using cleanup = new AsyncDisposableStack();
    const prompts = cleanup.use(partialPrompts());
    const { view, editor } = await openProfile("liquid");
    cleanup.defer(() => act(async () => view.close()));
    cleanup.defer(() => view.contentEl.remove());

    await act(() => {
      editor.focus();
      editor.dispatch({ selection: { anchor: 4 } });
    });

    expect(rightClick(editor)).toBeNull();
    expect(prompts.opened).toBe(0);
  });
});

describe("the preview session of a plain Template Document", () => {
  const CITATION_SOURCE = `---
language: liquid
---
{{ zt.citations | pandoc_cite }}
`;

  async function openCitation() {
    const fixture = await createRenderFixture();
    const harness = setup({
      runtime: testRuntime(),
      previewRender: fixture.deps,
      templates: stubService<TemplateWorkbenchDeps["templates"]>("Templates", {
        "compile-status-changed": Stream.empty,
        loaded: true,
        getPartialNames: () => [],
        getPartialDocuments: () => [],
        materializeCitationTemplate: vi.fn(),
      }),
    });
    const file = new TFile();
    file.path = "templates/zotlit-citation.md";
    harness.view.file = file;
    harness.view.setViewData(CITATION_SOURCE, true);
    return { ...harness, fixture };
  }

  it("follows the document context and the source the editor holds", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view, fixture } = await openCitation();
    cleanup.use(fixture);
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());

    expect(view.registry.get(view.model.document)).toMatchObject({
      path: "templates/zotlit-citation.md",
    });
    expect(view.registry.get(view.workbench.document.kind)).toBe("citation");
    expect(view.registry.get(view.workbench.document.source)).toBe(
      CITATION_SOURCE,
    );
    expect(view.registry.get(view.workbench.input).hold).toBe(false);

    const edited = CITATION_SOURCE.replace("pandoc_cite", "pandoc_cite: 'alt'");
    await act(async () => view.setViewData(edited, false));

    expect(view.registry.get(view.workbench.document.source)).toBe(edited);
  });
});

describe("Template Workbench Item choice", () => {
  const FIRST = "FIRST234";
  const LATER = "LATER234";

  function heldReads() {
    const started: string[] = [];
    const interrupted: string[] = [];
    const starts = Effect.runSync(Queue.unbounded<void>());
    const stops = Effect.runSync(Queue.unbounded<void>());
    const zoteroReads = stubService<TemplateWorkbenchDeps["zoteroReads"]>(
      "ZoteroReads",
      {
        state: "ready",
        reads: stubService<TemplateWorkbenchDeps["zoteroReads"]["reads"]>(
          "ZoteroReadsApi",
          {
            ItemsByIndexedKeys: ({ indexedKeys }) =>
              Effect.callback<never>(() => {
                const key = indexedKeys[0]!;
                started.push(key);
                Queue.offerUnsafe(starts, undefined);
                return Effect.sync(() => {
                  interrupted.push(key);
                  Queue.offerUnsafe(stops, undefined);
                });
              }),
          },
        ),
      },
    );
    return {
      zoteroReads,
      started,
      interrupted,
      start: Queue.take(starts),
      stop: Queue.take(stops),
    };
  }

  it.effect(
    "interrupts the older Item read when a newer selection starts",
    () =>
      Effect.gen(function* () {
        const reads = heldReads();
        const { view } = setup({
          runtime: testRuntime(),
          zoteroReads: reads.zoteroReads,
        });
        const first = yield* Effect.forkChild(
          view.selectItem({ id: FIRST, title: "First" }),
          { startImmediately: true },
        );
        yield* reads.start;
        expect(reads.started).toEqual([FIRST]);
        yield* Effect.forkChild(
          view.selectItem({ id: LATER, title: "Later" }),
          { startImmediately: true },
        );
        yield* reads.start;
        expect(reads.started).toEqual([FIRST, LATER]);
        expect(yield* Fiber.join(first)).toBe(false);
        expect(reads.interrupted).toEqual([FIRST]);
      }),
  );

  it.effect("interrupts every pending command when the view closes", () =>
    Effect.gen(function* () {
      const reads = heldReads();
      using prompts = partialPrompts();
      const { view } = setup({
        runtime: testRuntime(),
        zoteroReads: reads.zoteroReads,
      });
      const selecting = yield* Effect.forkChild(
        view.selectItem({ id: FIRST, title: "First" }),
        { startImmediately: true },
      );
      const extracting = yield* Effect.forkChild(view.extractPartial("venue"), {
        startImmediately: true,
      });
      yield* reads.start;
      expect(reads.started).toEqual([FIRST]);
      const prompt = yield* Effect.promise(() => prompts.next());
      expect(prompt.isOpen).toBe(true);
      yield* Effect.promise(() => view.close());
      yield* reads.stop;
      expect(reads.interrupted).toEqual([FIRST]);
      expect(prompt.isOpen).toBe(false);
      const extracted = yield* Fiber.await(extracting);
      expect(
        Exit.isFailure(extracted) && Cause.hasInterruptsOnly(extracted.cause),
      ).toBe(true);
      const exit = yield* Fiber.await(selecting);
      expect(
        Exit.isSuccess(exit)
          ? exit.value
          : !Cause.hasInterruptsOnly(exit.cause),
      ).toBe(false);
    }),
  );

  it.effect(
    "keeps a later selection over a chosen Item whose read still runs",
    () =>
      Effect.gen(function* () {
        const firstRead = Promise.withResolvers<void>();
        const firstReading = Promise.withResolvers<void>();
        let gated = false;
        const zoteroReads = yield* Effect.acquireDisposable(
          Effect.sync(() =>
            inProcessReadsService(
              memoryOpener(() =>
                seedWorksSql([
                  { itemID: 1, key: FIRST, title: "First paper" },
                  { itemID: 2, key: LATER, title: "Later paper" },
                ]),
              ).open,
              {
                wrap: (client) => ({
                  ...client,
                  ItemsByIndexedKeys: ((
                    payload: { readonly indexedKeys: readonly string[] },
                    options?: object,
                  ) => {
                    const read = (
                      client.ItemsByIndexedKeys as unknown as (
                        payload: object,
                        options?: object,
                      ) => Effect.Effect<unknown>
                    )(payload, options);
                    return gated && payload.indexedKeys.includes(FIRST)
                      ? Effect.andThen(
                          Effect.promise(() => {
                            firstReading.resolve();
                            return firstRead.promise;
                          }),
                          read,
                        )
                      : read;
                  }) as unknown as ZoteroReadsClient["ItemsByIndexedKeys"],
                }),
              },
            ),
          ),
        );
        const { reads } = zoteroReads;
        const items = yield* reads.ItemsByIndexedKeys({ indexedKeys: [FIRST] });
        const first = items.get(FIRST)!;
        gated = true;
        const { view } = setup({
          runtime: testRuntime(),
          services: { zoteroReads },
          itemLookup: stubService<TemplateWorkbenchDeps["itemLookup"]>(
            "ItemLookup",
            {
              search: async () => [
                {
                  item: first,
                  matches: [],
                  library: null,
                  cited: false,
                },
              ],
              openSession: () => ({
                search: async () => [],
                state: () => ({ _tag: "Ready", updating: false }),
                close: () => {},
                [Symbol.dispose]() {},
              }),
            },
          ),
        });
        const open = yield* watchModal("open");

        const chosen = yield* Effect.forkChild(view.chooseItem(), {
          startImmediately: true,
        });
        yield* open.next;
        expect(open).toHaveBeenCalledOnce();
        const modal = open.mock.contexts[0] as SuggestModal<{ id: string }>;
        const rows = yield* Effect.promise(async () =>
          modal.getSuggestions(""),
        );
        modal.selectSuggestion(
          rows.find((row) => row.id === FIRST)!,
          new KeyboardEvent("keydown", { key: "Enter" }),
        );
        modal.close();
        yield* Effect.promise(() => firstReading.promise);
        expect(
          yield* view.selectItem({ id: LATER, title: "Later paper" }),
        ).toBe(true);
        firstRead.resolve();

        expect(yield* Fiber.join(chosen)).toBe(true);
        expect(viewState(view).item).toMatchObject({ id: LATER });
        yield* reach(
          view.registry,
          view.model.read,
          (read) => read.status === "ready",
        );
        expect(view.registry.get(view.model.title)).toContain("Later paper");
      }),
  );
  it.effect(
    "lists the sentence that the search index is not complete in place of found papers, with the action words, and opens the Search index row in place of a paper",
    () =>
      Effect.gen(function* () {
        const opened: SearchTarget[] = [];
        const { view } = setup({
          runtime: testRuntime(),
          itemLookup: stubService<TemplateWorkbenchDeps["itemLookup"]>(
            "ItemLookup",
            {
              search: async () => [],
              state: () => ({ _tag: "Incomplete", problem: "disk I/O error" }),
              open: (target) => {
                opened.push(target);
              },
              openSession: () => ({
                search: async () => [],
                state: () => ({
                  _tag: "Incomplete",
                  problem: "disk I/O error",
                }),
                close: () => {},
                [Symbol.dispose]() {},
              }),
            },
          ),
        });
        const shown = yield* watchModal("open");
        const chosen = yield* Effect.forkChild(view.chooseItem(), {
          startImmediately: true,
        });
        yield* shown.next;
        expect(shown).toHaveBeenCalledOnce();
        const chooser = shown.mock.contexts[0] as SuggestModal<{
          id: string;
          label: string;
          hint?: string;
        }>;
        const rows = yield* Effect.promise(async () =>
          chooser.getSuggestions("Engelbart"),
        );
        const notice = rows.find((row) => row.id === "search-notice");

        expect(notice?.label).toBe(m.item_search_index_incomplete_row());
        expect(notice?.hint).toBe(m.item_search_component_open_settings());
        chooser.selectSuggestion(
          notice!,
          new KeyboardEvent("keydown", { key: "Enter" }),
        );
        expect(yield* Fiber.join(chosen)).toBe(false);
        expect(opened).toEqual([
          { kind: "setting", row: "settings_search_index" },
        ]);
      }),
  );
  it.effect(
    "keeps the chooser open when the progress line of the search index is chosen",
    () =>
      Effect.gen(function* () {
        const building: SearchState = {
          _tag: "Building",
          done: 120,
          total: 7000,
        };
        const { view } = setup({
          runtime: testRuntime(),
          itemLookup: stubService<TemplateWorkbenchDeps["itemLookup"]>(
            "ItemLookup",
            {
              search: async () => [],
              state: () => building,
              openSession: () => ({
                search: async () => [],
                state: () => building,
                close: () => {},
                [Symbol.dispose]() {},
              }),
            },
          ),
        });
        const shown = yield* watchModal("open");
        using closed = vi.spyOn(SuggestModal.prototype, "close");
        const chosen = yield* Effect.forkChild(view.chooseItem(), {
          startImmediately: true,
        });
        yield* shown.next;
        expect(shown).toHaveBeenCalledOnce();
        const chooser = shown.mock.contexts[0] as SuggestModal<{
          id: string;
          label: string;
        }>;
        const rows = yield* Effect.promise(async () =>
          chooser.getSuggestions("Engelbart"),
        );
        const progress = rows.find((row) => row.id === "search-notice");

        expect(progress?.label).toBe(
          m.item_search_index_building({ done: 120, total: 7000 }),
        );
        chooser.selectSuggestion(
          progress!,
          new KeyboardEvent("keydown", { key: "Enter" }),
        );
        expect(closed).not.toHaveBeenCalled();
        chooser.close();
        expect(yield* Fiber.join(chosen)).toBe(false);
      }),
  );
  it.effect(
    "searches again while the chooser shows the progress line when the state of search changes, so the found paper replaces it when the build ends",
    () =>
      Effect.gen(function* () {
        const zoteroReads = yield* Effect.acquireDisposable(
          Effect.sync(() =>
            inProcessReadsService(
              memoryOpener(() =>
                seedWorksSql([{ itemID: 1, key: FIRST, title: "First paper" }]),
              ).open,
            ),
          ),
        );
        const first = (yield* zoteroReads.reads.ItemsByIndexedKeys({
          indexedKeys: [FIRST],
        })).get(FIRST)!;
        const states = testEvent<SearchState>();
        let state: SearchState = { _tag: "Building", done: 120, total: 7000 };
        const { view } = setup({
          runtime: testRuntime(),
          services: { searchStates: states.stream },
          itemLookup: stubService<TemplateWorkbenchDeps["itemLookup"]>(
            "ItemLookup",
            {
              search: async () => [],
              state: () => state,
              openSession: () => ({
                search: async () =>
                  state._tag === "Ready"
                    ? [
                        {
                          item: first,
                          matches: [],
                          library: null,
                          cited: false,
                        },
                      ]
                    : [],
                state: () => state,
                close: () => {},
                [Symbol.dispose]() {},
              }),
            },
          ),
        });
        const shown = yield* watchModal("open");
        const chosen = yield* Effect.forkChild(view.chooseItem(), {
          startImmediately: true,
        });
        yield* shown.next;
        const chooser = shown.mock.contexts[0] as SuggestModal<{
          id: string;
          label: string;
        }>;
        void chooser.onOpen();
        const typed = Promise.withResolvers<void>();
        Object.defineProperty(chooser, "inputEl", {
          value: {
            dispatchEvent: (event: Event) => {
              if (event.type === "input") typed.resolve();
              return true;
            },
          },
        });
        yield* Effect.promise(async () => chooser.getSuggestions("Engelbart"));
        yield* Effect.promise(() =>
          states.whenSubscribers((count) => count === 1),
        );

        state = { _tag: "Ready", updating: false };
        states.emit(state);
        yield* Effect.promise(() => typed.promise);
        const rows = yield* Effect.promise(async () =>
          chooser.getSuggestions("Engelbart"),
        );

        expect(rows.some((row) => row.id === FIRST)).toBe(true);
        expect(rows.some((row) => row.id === "search-notice")).toBe(false);
        chooser.close();
        expect(yield* Fiber.join(chosen)).toBe(false);
      }),
  );
  it.effect(
    "shows the found paper with no keystroke when the Resource Pack comes back, the search index is first idle with an empty answer, then ready",
    () =>
      Effect.gen(function* () {
        const zoteroReads = yield* Effect.acquireDisposable(
          Effect.sync(() =>
            inProcessReadsService(
              memoryOpener(() =>
                seedWorksSql([{ itemID: 1, key: FIRST, title: "First paper" }]),
              ).open,
            ),
          ),
        );
        const first = (yield* zoteroReads.reads.ItemsByIndexedKeys({
          indexedKeys: [FIRST],
        })).get(FIRST)!;
        const states = testEvent<SearchState>();
        let state: SearchState = {
          _tag: "ComponentMissing",
          component: "search-tokenizer",
          cause: { kind: "pack-absent" },
        };
        const { view } = setup({
          runtime: testRuntime(),
          services: { searchStates: states.stream },
          itemLookup: stubService<TemplateWorkbenchDeps["itemLookup"]>(
            "ItemLookup",
            {
              search: async () => [],
              state: () => state,
              openSession: () => ({
                search: async () =>
                  state._tag === "Ready"
                    ? [
                        {
                          item: first,
                          matches: [],
                          library: null,
                          cited: false,
                        },
                      ]
                    : [],
                state: () => state,
                close: () => {},
                [Symbol.dispose]() {},
              }),
            },
          ),
        });
        const shown = yield* watchModal("open");
        const chosen = yield* Effect.forkChild(view.chooseItem(), {
          startImmediately: true,
        });
        yield* shown.next;
        const chooser = shown.mock.contexts[0] as SuggestModal<{
          id: string;
          label: string;
        }>;
        const answers =
          yield* Queue.unbounded<readonly { id: string; label: string }[]>();
        Object.defineProperty(chooser, "inputEl", {
          value: {
            value: "流域",
            dispatchEvent(this: { value: string }, event: Event) {
              if (event.type === "input")
                void Promise.resolve(chooser.getSuggestions(this.value)).then(
                  (rows) => Queue.offerUnsafe(answers, rows),
                );
              return true;
            },
          },
        });
        void chooser.onOpen();
        const missing = yield* Effect.promise(async () =>
          chooser.getSuggestions("流域"),
        );
        expect(missing.find((row) => row.id === "search-notice")?.label).toBe(
          m.item_search_component_missing(),
        );
        yield* Effect.promise(() =>
          states.whenSubscribers((count) => count === 1),
        );

        state = { _tag: "Idle" };
        states.emit(state);
        const idle = yield* Queue.take(answers);
        expect(idle.some((row) => row.id === "search-notice")).toBe(false);
        expect(idle.some((row) => row.id === FIRST)).toBe(false);

        state = { _tag: "Ready", updating: false };
        states.emit(state);
        const ready = yield* Queue.take(answers);

        expect(ready.some((row) => row.id === FIRST)).toBe(true);
        expect(ready.some((row) => row.id === "search-notice")).toBe(false);
        chooser.close();
        expect(yield* Fiber.join(chosen)).toBe(false);
      }),
  );
  it.effect(
    "closes the Zotero search when the view closes while it is open",
    () =>
      Effect.gen(function* () {
        const { view } = setup({
          runtime: testRuntime(),
          itemLookup: stubService<TemplateWorkbenchDeps["itemLookup"]>(
            "ItemLookup",
            {
              search: async () => [],
              openSession: () => ({
                search: async () => [],
                state: () => ({ _tag: "Ready", updating: false }),
                close: () => {},
                [Symbol.dispose]() {},
              }),
            },
          ),
        });
        const open = yield* watchModal("open");
        const close = yield* watchModal("close");
        const chosen = yield* Effect.forkChild(view.chooseItem(), {
          startImmediately: true,
        });
        yield* open.next;
        expect(open).toHaveBeenCalledOnce();
        const chooser = open.mock.contexts[0] as SuggestModal<{ id: string }>;
        chooser.selectSuggestion(
          (yield* Effect.promise(async () => chooser.getSuggestions(""))).find(
            (row) => row.id === "search-zotero",
          )!,
          new KeyboardEvent("keydown", { key: "Enter" }),
        );
        yield* open.next;
        expect(open).toHaveBeenCalledTimes(2);
        const picker = open.mock.contexts[1];
        yield* Effect.promise(() => view.close());
        while ((yield* close.next) !== picker);
        expect(close.mock.contexts).toContain(picker);
        const exit = yield* Fiber.await(chosen);
        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
      }),
  );
});

describe("the side panels of the Template Workbench View", () => {
  const actionOf = (view: TemplateWorkbenchView, title: string) =>
    (view as unknown as MockItemView).actions.find(
      (element) => element.getAttribute("aria-label") === title,
    )!;
  const region = (view: TemplateWorkbenchView, name: string) =>
    [...view.contentEl.querySelectorAll<HTMLElement>("[role=region]")].find(
      (element) => {
        const nameId = element.getAttribute("aria-labelledby");
        return (
          !element.hasAttribute("aria-label") &&
          nameId !== null &&
          element.querySelector(`[id="${nameId}"]`)?.textContent === name
        );
      },
    ) ?? null;
  it("measures the leaf from the window its tab moves to", async () => {
    using migration = windowMigration();
    const { view } = setup();
    await act(async () => view.open());
    const box = view.contentEl.querySelector("[data-workbench-panels]")!;
    expect(box).not.toBeNull();
    const size = { width: 1200, height: 800 };
    for (const [name, axis] of [
      ["clientWidth", "width"],
      ["clientHeight", "height"],
    ] as const)
      Object.defineProperty(box, name, {
        configurable: true,
        get: () => size[axis],
      });
    let resized: (() => void) | null = null;
    const observed: Element[] = [];
    class PopoutResizeObserver {
      constructor(listener: () => void) {
        resized = listener;
      }
      observe(element: Element) {
        observed.push(element);
      }
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", PopoutResizeObserver);
    await act(async () => migration.move(window));
    vi.unstubAllGlobals();
    expect(observed).toEqual([box]);
    size.width = 520;
    await act(async () => resized?.());
    expect(view.registry.get(view.viewSize)).toMatchObject({
      width: 520,
      height: 800,
    });
    await act(async () => view.close());
  });

  const paneMenuOf = (view: TemplateWorkbenchView) => {
    const menu = new Menu();
    view.onPaneMenu(menu as never, "more-options");
    return menu;
  };
  const paneMenu = (view: TemplateWorkbenchView) => paneMenuOf(view).items;
  const entry = (view: TemplateWorkbenchView, title: string) =>
    menuEntries(paneMenuOf(view)).find((item) => item.title === title);

  it("leads the pane menu with the view's own actions, and folds the rare ones away", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    await act(async () => view.togglePreview());
    setViewItem(view, { id: "PAPER001g42", title: "Paper" });
    await act(async () =>
      view.registry.set(view.viewSize, { width: 1200, height: 800 }),
    );
    const items = paneMenu(view);
    expect(
      items
        .filter((item) => item.section === MENU_SECTION.pane)
        .map((item) => item.title),
    ).toEqual([
      m.workbench_show_fields(),
      m.workbench_show_preview(),
      m.workbench_choose_item(),
      m.workbench_choose_annotation(),
      m.workbench_view_preview(),
      m.workbench_preview_resize(),
      m.workbench_advanced(),
      m.workbench_undo(),
      m.workbench_redo(),
    ]);
    expect(
      items
        .filter((item) => item.section === MENU_SECTION.action)
        .map((item) => item.title),
    ).toEqual([
      m.template_data_explorer_menu_export_json(),
      m.workbench_help(),
    ]);
    expect(entry(view, m.workbench_undo())?.disabled).toBe(true);
    const preview = entry(view, m.workbench_view_preview())!;
    expect(preview.submenu?.items.map((item) => item.title)).toEqual([
      m.workbench_preview_as_new_note(),
      m.workbench_preview_as_updated_note(),
      m.workbench_preview_updated_section(),
      m.workbench_preview_auto_refresh(),
      m.workbench_show_markdown(),
      m.workbench_refresh_item(),
    ]);
    expect(
      entry(view, m.workbench_help())?.submenu?.items.map((item) => item.title),
    ).toEqual([
      m.workbench_docs_guide(),
      m.workbench_docs_note(),
      m.workbench_docs_data(),
      m.workbench_problems_community(),
    ]);
    expect(entry(view, m.workbench_advanced())?.checked).toBe(false);
    await act(async () => entry(view, m.workbench_advanced())!.click());
    expect(viewState(view).advanced).toBe(true);
    expect(entry(view, m.workbench_advanced())?.checked).toBe(true);
  });

  it("sizes the Preview from the pane menu, and has the panels announce it", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    await act(async () => view.togglePreview());
    await act(async () =>
      view.registry.set(view.viewSize, { width: 1600, height: 800 }),
    );
    const resize = entry(view, m.workbench_preview_resize())!;
    expect(
      resize.submenu?.items.map((item) => [item.title, item.disabled]),
    ).toEqual([
      [m.workbench_panel_wider(), false],
      [m.workbench_panel_narrower(), false],
      [m.workbench_panel_reset_width(), true],
    ]);
    const before = view.registry.get(view.workbench.panels).preview.width;
    await act(async () => entry(view, m.workbench_panel_wider())!.click());
    expect(view.registry.get(view.workbench.panels).preview.width).toBe(
      before + 64,
    );
    expect(view.registry.get(view.workbench.sizedFromMenu)).toBe("preview");
    expect(entry(view, m.workbench_panel_reset_width())?.disabled).toBe(false);
  });

  it("offers the Preview's settings in the pane menu while the panel shows, and saves them", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    expect(entry(view, m.workbench_preview_auto_refresh())).toBeUndefined();
    await act(async () => actionOf(view, m.workbench_show_preview()).click());
    expect(entry(view, m.workbench_show_preview())?.checked).toBe(true);
    const choices = [
      m.workbench_preview_as_new_note(),
      m.workbench_preview_as_updated_note(),
      m.workbench_preview_updated_section(),
      m.workbench_preview_auto_refresh(),
      m.workbench_show_markdown(),
    ];
    expect(entry(view, m.workbench_view_preview())?.section).toBe("pane");
    expect(
      entry(view, m.workbench_view_preview())?.submenu?.items.map(
        (item) => item.title,
      ),
    ).toEqual(expect.arrayContaining(choices));
    expect(entry(view, m.workbench_preview_as_new_note())?.checked).toBe(true);
    expect(entry(view, m.workbench_preview_auto_refresh())?.checked).toBe(true);
    await act(async () =>
      entry(view, m.workbench_preview_as_updated_note())!.click(),
    );
    await act(async () =>
      entry(view, m.workbench_preview_auto_refresh())!.click(),
    );
    expect(entry(view, m.workbench_preview_as_updated_note())?.checked).toBe(
      true,
    );
    expect(entry(view, m.workbench_preview_auto_refresh())?.checked).toBe(
      false,
    );
    const saved = view.getState();
    const restored = setup();
    cleanup.defer(() => act(async () => restored.view.close()));
    await act(async () => restored.view.setState(saved, { history: false }));
    expect(restored.view.registry.get(restored.view.workbench.preview)).toEqual(
      {
        mode: "update",
        live: false,
        showMarkdown: false,
        showManaged: false,
      },
    );
  });

  it("restores the reader's choices from a view an older build saved", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup();
    cleanup.defer(() => act(async () => view.close()));
    await act(async () =>
      view.setState(
        {
          file: "Templates/Profile.md",
          tab: "note",
          itemIndexedKey: null,
          annotationId: "example:underline",
          variant: "alt",
          citationExample: null,
          advanced: false,
          preview: {
            mode: "update",
            live: false,
            showMarkdown: true,
            showManaged: false,
          },
        },
        { history: false },
      ),
    );
    expect(view.registry.get(view.workbench.choices)).toMatchObject({
      annotationId: "example:underline",
      variant: "alt",
      citationExample: null,
      preview: {
        mode: "update",
        live: false,
        showMarkdown: true,
        showManaged: false,
      },
    });
    expect(view.registry.get(view.workbench.examples).example?.id).toBe(
      "example:underline",
    );
  });

  it("opens the editor's Problems area on a failed Run from the Preview panel", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { view } = setup({
      runtime: testRuntime(),
      render: (request) =>
        Effect.succeed({
          ...emptyRender(renderIdentity(request)),
          diagnostics: [
            {
              code: "missing-partial",
              part: "render",
              params: { name: "venue-line" },
            },
          ],
        }),
    });
    cleanup.defer(() => act(async () => view.close()));
    await act(async () => view.open());
    await act(async () =>
      chooseSample(view, SAMPLE_ITEMS[0]!, { live: false }),
    );
    await act(async () => actionOf(view, m.workbench_show_preview()).click());
    const toggle = () =>
      [...view.contentEl.querySelectorAll<HTMLElement>("[aria-expanded]")].find(
        (button) =>
          button.getAttribute("aria-label") === m.workbench_problem_show() ||
          button.getAttribute("aria-label") === m.workbench_problems_return(),
      )!;
    const run = [
      ...region(view, m.workbench_view_preview())!.querySelectorAll("button"),
    ].find((button) => button.textContent === m.workbench_preview_run())!;
    const attempt = renderState(view).attempt;
    await act(async () => {
      run.click();
      await whenAtom(
        view.registry,
        view.workbench.scheduler.state,
        (state) => state.attempt > attempt,
      );
    });
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(view.contentEl.textContent).toContain(
      m.workbench_problems_object_partial({ name: "venue-line" }),
    );
  });
});

describe("the Fields panel of the Template Workbench View", () => {
  beforeEach(() => setMockPlatform({ isMacOS: false }));
  afterEach(resetMockPlatform);
  const actionOf = (view: TemplateWorkbenchView, title: string) =>
    (view as unknown as MockItemView).actions.find(
      (element) => element.getAttribute("aria-label") === title,
    )!;
  const fields = (_view: TemplateWorkbenchView) =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
      (dialog) =>
        document.getElementById(dialog.getAttribute("aria-labelledby") ?? "")
          ?.textContent === m.workbench_view_fields(),
    ) ?? null;
  const openFields = (view: TemplateWorkbenchView) =>
    view.registry.set(view.workbench.fieldsPanel, "open");
  const openView = async (view: ReturnType<typeof setup>["view"]) => {
    await view.open();
    document.body.append(
      view.contentEl,
      ...(view as unknown as MockItemView).actions,
    );
  };

  it("hands focus to the Fields action when a narrower leaf takes the docked panel that held it", async () => {
    const { view } = setup();
    await act(async () => openView(view));
    await act(async () =>
      view.registry.set(view.viewSize, { width: 1200, height: 800 }),
    );
    const show = actionOf(view, m.workbench_view_fields());
    await act(async () => show.click());
    const pin = [...fields(view)!.querySelectorAll("button")].find(
      (button) =>
        button.getAttribute("aria-label") === m.workbench_fields_pin(),
    )!;
    await act(async () => pin.click());
    const dock = view.contentEl.querySelector<HTMLElement>(
      '[data-panel="fields"]',
    )!;
    expect(dock.contains(document.activeElement)).toBe(true);
    await act(async () =>
      view.registry.set(view.viewSize, { width: 560, height: 800 }),
    );
    expect(view.contentEl.querySelector('[data-panel="fields"]')).toBeNull();
    expect(document.activeElement).toBe(show);
    await act(async () => view.close());
  });

  it("follows the editor's root, and keeps the root the reader moved to until the editor's root changes", async () => {
    const { view } = setup();
    const paper = SAMPLE_ITEMS[1]!;
    await act(async () => openView(view));
    await act(async () => openFields(view));
    await act(async () => chooseSample(view, paper));
    const back = () =>
      [...fields(view)!.querySelectorAll<HTMLElement>("[aria-label]")].find(
        (button) =>
          button.getAttribute("aria-label") ===
          m.template_data_explorer_back_to_note_root(),
      );
    await act(() =>
      whenAtom(
        view.registry,
        view.fields.state,
        (state) => state.status === "ready" && state.root === "note",
      ),
    );
    expect(fields(view)?.textContent).toContain(paper.item.title);
    expect(back()).toBeUndefined();
    await act(async () => view.change.setRoot("annotation"));
    await act(() =>
      whenAtom(
        view.registry,
        view.fields.state,
        (state) => state.status === "ready" && state.root === "annotation",
      ),
    );
    expect(back()).toBeDefined();
    await act(async () => back()!.click());
    expect(back()).toBeUndefined();
    expect(viewState(view).root).toBe("annotation");
    await act(async () => view.change.setRoot("filename"));
    expect(view.registry.get(view.fields.root)).toBe("filename");
    await act(async () => view.change.setRoot("annotation"));
    expect(view.registry.get(view.fields.root)).toBe("annotation");
    expect(back()).toBeDefined();
    await act(async () => back()!.click());
    expect(view.registry.get(view.fields.root)).toBe("note");
    await act(async () => chooseSample(view, SAMPLE_ITEMS[0]!));
    expect(view.registry.get(view.fields.root)).toBe("annotation");
    await act(async () => view.close());
  });

  it("shows the annotation the editor chose on its Annotation root", async () => {
    const { view } = setup();
    await act(async () => openView(view));
    await act(async () => openFields(view));
    await act(async () => chooseSample(view, SAMPLE_ITEMS[1]!));
    await act(async () => view.change.setRoot("annotation"));
    await act(() =>
      whenAtom(
        view.registry,
        view.fields.state,
        (state) => state.status === "ready" && state.root === "annotation",
      ),
    );
    expect(fields(view)?.textContent).toContain("CNPAN26A");
    const { current } = view.registry.get(view.workbench.examples);
    await act(async () =>
      view.registry.update(view.workbench.choices, (picks) => ({
        ...picks,
        annotationId: current[1]!.id,
      })),
    );
    await act(() =>
      whenAtom(
        view.registry,
        view.fields.state,
        (state) =>
          state.status === "ready" && state.annotationId === current[1]!.id,
      ),
    );
    expect(fields(view)?.textContent).toContain("CNPVL26A");
    expect(fields(view)?.textContent).not.toContain("CNPAN26A");
    await act(async () => view.close());
  });

  it("lists the Citation example set and Variant the editor chose on the Citation root", async () => {
    const { view } = setup();
    await act(async () => openView(view));
    await act(async () => view.change.setRoot("citation"));
    const data = () => view.registry.get(view.fields.state).data;
    await act(async () =>
      view.registry.update(view.workbench.choices, (picks) => ({
        ...picks,
        variant: "alt" as const,
        citationExample: "two-items" as const,
      })),
    );
    expect(data()).toMatchObject({ variant: "alt" });
    expect(data()!["citations"]).toHaveLength(2);
    await act(async () => {
      view.registry.update(view.workbench.choices, (picks) => ({
        ...picks,
        citationExample: null,
      }));
      chooseSample(view, SAMPLE_ITEMS[0]!);
    });
    await whenAtom(
      view.registry,
      view.fields.state,
      (state) =>
        Array.isArray(state.data?.["citations"]) &&
        state.data["citations"].length === 1,
    );
    expect(data()!["citations"]).toHaveLength(1);
    expect(data()).toMatchObject({ variant: "alt" });
    await act(async () => view.close());
  });

  it("names an unavailable Item with its message", async () => {
    const { view } = setup();
    await act(async () => openView(view));
    await act(async () =>
      setViewItem(view, { id: "sample:missing", title: null }),
    );
    await whenAtom(
      view.registry,
      view.fields.state,
      (state) => state.status === "error",
    );
    expect(view.registry.get(view.fields.state)).toMatchObject({
      status: "error",
      error: m.workbench_example_missing_item(),
    });
    await act(async () => view.close());
  });

  it("exports the root the panel shows", async () => {
    await using zoteroReads = inProcessReadsService(
      memoryOpener(() =>
        seedWorksSql([{ itemID: 1, key: "FIRST234", title: "First paper" }]),
      ).open,
    );
    const { view } = setup({
      runtime: testRuntime(),
      services: { zoteroReads },
      pluginVersion: "2.1.3",
    });
    document.body.append(view.contentEl);
    try {
      await act(async () => openView(view));
      await act(async () => {
        openFields(view);
        setViewItem(view, { id: "FIRST234", title: "First paper" });
        view.change.setRoot("annotation");
      });
      const back = () =>
        [...fields(view)!.querySelectorAll<HTMLElement>("[aria-label]")].find(
          (button) =>
            button.getAttribute("aria-label") ===
            m.template_data_explorer_back_to_note_root(),
        );
      await act(() =>
        whenAtom(
          view.registry,
          view.fields.state,
          (state) => state.status === "ready" && state.root === "annotation",
        ),
      );
      expect(back()).toBeDefined();
      const exportEntry = () => {
        const menu = new Menu();
        view.onPaneMenu(menu as never, "more-options");
        return menuEntries(menu).find((item) => item.icon === "file-json");
      };
      await whenAtom(
        view.registry,
        view.workbench.examples,
        () =>
          view.templateDataExportLabel() ===
          m.template_data_explorer_export_selected_paper(),
      );
      expect(exportEntry()?.title).toBe(
        m.template_data_explorer_export_selected_paper(),
      );
      await act(async () => back()!.click());
      expect(viewState(view).root).toBe("annotation");
      using set = vi.spyOn(view.registry, "set");
      const entry = exportEntry()!;
      expect(entry.title).toBe(m.template_data_explorer_menu_export_json());
      entry.click();
      expect(set).toHaveBeenCalledWith(expect.anything(), {
        indexedKey: "FIRST234",
        root: "note",
        pluginVersion: "2.1.3",
      });
    } finally {
      await act(async () => view.close());
      view.contentEl.remove();
    }
  });
});
