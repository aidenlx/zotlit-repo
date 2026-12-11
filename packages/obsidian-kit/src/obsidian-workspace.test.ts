import { it } from "@effect/vitest";
import { Context, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect";
import type {
  Editor,
  Workspace as WorkspaceApi,
  WorkspaceContainer,
  WorkspaceLeaf,
} from "obsidian";
import { MarkdownView, TextFileView, TFile } from "obsidian";
import { expect, vi } from "vitest";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { MemoryWorkspace } from "./__fixtures__/obsidian-workspace.ts";

import { Menu } from "#__mocks__/obsidian.ts";
import { ObsidianApp } from "#obsidian-app.ts";
import {
  insertionEditor,
  keptInsertion,
  layerWorkspace,
  layerWorkspaceFrom,
  Workspace,
} from "#obsidian-workspace.ts";

function file(path: string): TFile {
  const file = new TFile();
  file.path = path;
  return file;
}

class MemoryTextView extends TextFileView {
  override getViewData(): string {
    return this.data;
  }
  override setViewData(data: string): void {
    this.data = data;
  }
  override clear(): void {
    this.data = "";
  }
  override getViewType(): string {
    return "markdown";
  }
}

const open = Effect.fnUntraced(function* (layer: Layer.Layer<Workspace>) {
  const scopeResult = yield* Effect.scope;
  const scope = yield* Scope.fork(scopeResult);
  const context = yield* Layer.buildWithScope(layer, scope);
  return { scope, workspace: Context.get(context, Workspace) };
});

it.effect("reads the live layer's workspace from ObsidianApp", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    source.activeFile = file("a.md");
    const { workspace } = yield* open(
      layerWorkspace.pipe(
        Layer.provide(
          Layer.succeed(
            ObsidianApp,
            stubService<ObsidianApp["Service"]>("ObsidianApp", {
              workspace: stubService<WorkspaceApi>("Workspace", {
                getActiveFile: () => source.getActiveFile(),
                on: vi.fn(() => ({})),
                offref: vi.fn(),
              }),
            }),
          ),
        ),
      ),
    );
    expect((yield* workspace.getActiveFile)?.path).toBe("a.md");
  }),
);

it.effect("finds the loaded text view of a file in any leaf", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const textView = (path: string, lastSavedData: string | null) => {
      const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        updateHeader() {},
      });
      Object.defineProperty(leaf, "app", { value: {} });
      const view = Object.assign(new MemoryTextView(leaf), {
        file: file(path),
        data: "edited",
        lastSavedData,
      });
      source.openLeaf("markdown", view);
      return view;
    };
    const loaded = textView("a.md", "saved");
    const unloaded = textView("b.md", null);
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    const loadedTextView = yield* workspace.loadedTextView(loaded.file);
    expect(loadedTextView).toBe(loaded);
    const unloadedView = yield* workspace.loadedTextView(unloaded.file);
    expect(unloadedView).toBeNull();
    const unopenedView = yield* workspace.loadedTextView(file("c.md"));
    expect(unopenedView).toBeNull();
  }),
);

it.effect("fails openLinkText with OpenLinkFailed when Obsidian rejects", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const error = new Error("No leaf");
    source.openLinkText = () => Promise.reject(error);
    const { workspace } = yield* open(layerWorkspaceFrom(source));

    const failure = yield* Effect.flip(workspace.openLinkText("a.md", ""));

    expect(failure).toMatchObject({
      _tag: "OpenLinkFailed",
      linktext: "a.md",
      message: "No leaf",
      cause: error,
    });
  }),
);

it.effect(
  "fails readWorkspaceFile and revealLeaf with their tagged failures when Obsidian rejects",
  () =>
    Effect.gen(function* () {
      const source = new MemoryWorkspace();
      const error = new Error("Disk busy");
      source.readWorkspaceFile = () => Promise.reject(error);
      source.revealLeaf = () => Promise.reject(error);
      const { workspace } = yield* open(layerWorkspaceFrom(source));
      const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {});

      const errorResult = yield* Effect.flip(
        Effect.asVoid(workspace.readWorkspaceFile),
      );
      expect(errorResult).toMatchObject({
        _tag: "WorkspaceFileReadFailed",
        message: "Disk busy",
        cause: error,
      });
      const revealFailure = yield* Effect.flip(workspace.revealLeaf(leaf));
      expect(revealFailure).toMatchObject({
        _tag: "RevealLeafFailed",
        message: "Disk busy",
        cause: error,
      });
    }),
);

it.effect("completes layoutReady at once when the layout is ready", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace({ layoutReady: true });
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    const fiber = yield* workspace.layoutReady.pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    expect(fiber.pollUnsafe()).toEqual(Exit.void);
  }),
);

it.effect("completes layoutReady inside Obsidian's callback", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    const fiber = yield* workspace.layoutReady.pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    expect(fiber.pollUnsafe()).toBeUndefined();
    source.layoutReady();
    expect(fiber.pollUnsafe()).toEqual(Exit.void);
    const again = yield* workspace.layoutReady.pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    expect(again.pollUnsafe()).toEqual(Exit.void);
  }),
);

it.effect("owns one listener per event name until the layer closes", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const names = ["file-open", "layout-change"];
    const { scope } = yield* open(layerWorkspaceFrom(source));
    expect(names.map((name) => source.listenerCount(name))).toEqual([1, 1]);
    yield* Scope.close(scope, Exit.void);
    expect(names.map((name) => source.listenerCount(name))).toEqual([0, 0]);
  }),
);

it.effect("reads the leaf of the active view", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    const activeLeaf = yield* workspace.activeLeaf;
    expect(activeLeaf).toBeNull();
    const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {});
    source.activeView = new MarkdownView(leaf);
    const viewLeaf = yield* workspace.activeLeaf;
    expect(viewLeaf).toBe(leaf);
  }),
);

it.effect("reads the active Markdown view", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    const activeMarkdownView = yield* workspace.activeMarkdownView;
    expect(activeMarkdownView).toBeNull();
    const view = new MarkdownView(
      stubService<WorkspaceLeaf>("WorkspaceLeaf", {}),
    );
    source.activeView = view;
    const withMarkdown = yield* workspace.activeMarkdownView;
    expect(withMarkdown).toBe(view);
    source.activeView = {};
    const withOtherView = yield* workspace.activeMarkdownView;
    expect(withOtherView).toBeNull();
  }),
);

it.effect(
  "fills the file menu inside Obsidian's callback, until the Scope closes",
  () =>
    Effect.gen(function* () {
      const source = new MemoryWorkspace();
      const { workspace } = yield* open(layerWorkspaceFrom(source));
      const scope = yield* Effect.scope;
      const menuScope = yield* Scope.fork(scope);
      yield* workspace
        .onFileMenu((menu, target, { source: from }) =>
          Effect.sync(() => {
            menu.addItem((item) => item.setTitle(`${from}:${target.path}`));
          }),
        )
        .pipe(Scope.provide(menuScope));
      const menu = new Menu();
      source.trigger("file-menu", menu, file("a.md"), "more-options");
      expect(menu.items.map((item) => item.title)).toEqual([
        "more-options:a.md",
      ]);
      yield* Scope.close(menuScope, Exit.void);
      expect(source.listenerCount("file-menu")).toBe(0);
    }),
);

declare module "#menu-events.ts" {
  interface ZotLitMenuEvents {
    "zotlit:test-row-menu": { readonly indexedKey: string };
  }
}

it.effect(
  "fills a menu that ZotLit raises inside the raise, until the Scope closes",
  () =>
    Effect.gen(function* () {
      const source = new MemoryWorkspace();
      const { workspace } = yield* open(layerWorkspaceFrom(source));
      const menuScope = yield* Scope.make();
      yield* workspace
        .onZotLitMenu("zotlit:test-row-menu", (menu, { indexedKey }) =>
          Effect.sync(() => {
            menu.addItem((item) => item.setTitle(indexedKey));
          }),
        )
        .pipe(Scope.provide(menuScope));
      const menu = new Menu();
      source.trigger("zotlit:test-row-menu", menu, { indexedKey: "ABCD2345" });
      expect(menu.items.map((item) => item.title)).toEqual(["ABCD2345"]);
      yield* Scope.close(menuScope, Exit.void);
      expect(source.listenerCount("zotlit:test-row-menu")).toBe(0);
    }),
);

it.effect("fills the editor menu inside Obsidian's callback", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    const view = new MarkdownView(
      stubService<WorkspaceLeaf>("WorkspaceLeaf", {}),
    );
    yield* workspace.onEditorMenu((menu, editor, info) =>
      Effect.sync(() => {
        menu.addItem((item) =>
          item.setTitle(
            `${editor.getValue()}:${info === view ? "view" : "other"}`,
          ),
        );
      }),
    );
    const menu = new Menu();
    const editor = stubService<Editor>("Editor", {
      getValue: () => "text",
    });
    source.trigger("editor-menu", menu, editor, view);
    expect(menu.items.map((item) => item.title)).toEqual(["text:view"]);
  }),
);

it.effect(
  "hands an editor change to its handler inside Obsidian's callback until the scope closes",
  () =>
    Effect.gen(function* () {
      const source = new MemoryWorkspace();
      const { workspace } = yield* open(layerWorkspaceFrom(source));
      const view = new MarkdownView(
        stubService<WorkspaceLeaf>("WorkspaceLeaf", {}),
      );
      const editor = stubService<Editor>("Editor", {});
      const changed: boolean[] = [];
      const changeScope = yield* Scope.make();
      yield* workspace
        .onEditorChange((from, info) =>
          Effect.sync(() => {
            changed.push(from === editor && info === view);
          }),
        )
        .pipe(Scope.provide(changeScope));
      source.trigger("editor-change", editor, view);
      expect(changed).toEqual([true]);
      yield* Scope.close(changeScope, Exit.void);
      expect(source.listenerCount("editor-change")).toBe(0);
    }),
);

it.effect("logs a failed menu handler and keeps the menu", () =>
  Effect.gen(function* () {
    using logs = captureLogRecords();
    const source = new MemoryWorkspace();
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    yield* workspace.onFileMenu(() =>
      cannotFail("The test menu handler dies on purpose", new Error("boom")),
    );
    const menu = new Menu();
    expect(() =>
      source.trigger("file-menu", menu, file("a.md"), "more-options"),
    ).not.toThrow();
    expect(logs.records).toMatchObject([
      { level: "error", text: "Menu handler failed" },
    ]);
  }),
);

it.effect(
  "streams each file-open and layout-change from when the consumer starts",
  () =>
    Effect.gen(function* () {
      const source = new MemoryWorkspace();
      source.activeFile = file("a.md");
      const { workspace } = yield* open(layerWorkspaceFrom(source));
      const opened = yield* workspace.changes.pipe(
        Stream.map((event) =>
          event._tag === "file-open"
            ? `${event._tag} ${event.file?.path ?? null}`
            : event._tag,
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );
      source.open(file("b.md"));
      source.trigger("layout-change");
      source.open(null);
      const openedResult = yield* Fiber.join(opened);
      expect(openedResult).toEqual([
        "file-open b.md",
        "layout-change",
        "file-open null",
      ]);
    }),
);

it.effect("delivers a deferred file-open on requestActiveLeafEvents", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    source.deferOpen(file("a.md"));
    expect(source.getActiveFile()).toBeNull();
    yield* workspace.requestActiveLeafEvents;
    expect(source.getActiveFile()?.path).toBe("a.md");
  }),
);

it.effect("streams each active-leaf-change and css-change", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {});
    const seen = yield* workspace.changes.pipe(
      Stream.map((event) =>
        event._tag === "active-leaf-change"
          ? `${event._tag} ${event.leaf === leaf}`
          : event._tag,
      ),
      Stream.take(3),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    source.trigger("active-leaf-change", leaf);
    source.trigger("css-change");
    source.trigger("active-leaf-change", null);
    const seenResult = yield* Fiber.join(seen);
    expect(seenResult).toEqual([
      "active-leaf-change true",
      "css-change",
      "active-leaf-change false",
    ]);
  }),
);

it.effect("reads the open leaves of one view type", () =>
  Effect.gen(function* () {
    const source = new MemoryWorkspace();
    const { workspace } = yield* open(layerWorkspaceFrom(source));
    const view = new MarkdownView(
      stubService<WorkspaceLeaf>("WorkspaceLeaf", {}),
    );
    const leaf = source.openLeaf("graph", view);
    const leavesOfType = yield* workspace.leavesOfType("graph");
    expect(leavesOfType).toEqual([leaf]);
    const localGraphLeaves = yield* workspace.leavesOfType("localgraph");
    expect(localGraphLeaves).toEqual([]);
  }),
);

it.effect(
  "reads the saved layout, and null where the build has no reader",
  () =>
    Effect.gen(function* () {
      const source = new MemoryWorkspace();
      source.savedLayout = { main: { id: "root" } };
      const { workspace } = yield* open(layerWorkspaceFrom(source));
      const workspaceFile = yield* workspace.readWorkspaceFile;
      expect(workspaceFile).toEqual({
        main: { id: "root" },
      });
      const bare = new MemoryWorkspace();
      Object.assign(bare, { readWorkspaceFile: undefined });
      const { workspace: moved } = yield* open(layerWorkspaceFrom(bare));
      const withoutReader = yield* moved.readWorkspaceFile;
      expect(withoutReader).toBeNull();
    }),
);

function windowEditor(container: WorkspaceContainer) {
  const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
    getContainer: () => container,
  });
  const view = new MarkdownView(leaf);
  let mode: "source" | "preview" = "source";
  Object.assign(leaf, { view });
  Object.assign(view, { getMode: () => mode });
  return {
    leaf,
    view,
    read: () => {
      mode = "preview";
    },
  };
}

it("keeps an insertion aimed at a pop-out note while the main window takes focus, and drops it when the pop-out turns to reading view or another of its tabs opens", () => {
  const mainWindow = stubService<WorkspaceContainer>("WorkspaceContainer", {});
  const popoutWindow = stubService<WorkspaceContainer>(
    "WorkspaceContainer",
    {},
  );
  const popout = windowEditor(popoutWindow);
  const main = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
    getContainer: () => mainWindow,
    view: undefined,
  });
  const recent = new Map<WorkspaceContainer | undefined, WorkspaceLeaf>([
    [mainWindow, main],
    [popoutWindow, popout.leaf],
  ]);
  const source = {
    activeEditor: null,
    getMostRecentLeaf: (root?: WorkspaceContainer) =>
      root === undefined ? main : (recent.get(root) ?? null),
  };
  const acrossWindows = {
    current: insertionEditor(source),
    kept: keptInsertion(source, popout.view),
  };
  recent.set(popoutWindow, windowEditor(popoutWindow).leaf);
  const afterSwitch = keptInsertion(source, popout.view);
  recent.set(popoutWindow, popout.leaf);
  popout.read();
  expect({
    acrossWindows,
    afterSwitch,
    reading: keptInsertion(source, popout.view),
  }).toEqual({
    acrossWindows: { current: null, kept: popout.view },
    afterSwitch: null,
    reading: null,
  });
});
