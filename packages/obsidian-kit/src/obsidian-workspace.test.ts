import { it } from "@effect/vitest";
import { Context, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { WorkspaceContainer, WorkspaceLeaf } from "obsidian";
import { MarkdownView, TextFileView, TFile } from "obsidian";
import { expect } from "vitest";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { MemoryWorkspace } from "./__fixtures__/obsidian-workspace.ts";
import { askToQuit } from "./__fixtures__/quit.ts";

import { Menu } from "#__mocks__/obsidian.ts";
import {
  insertionEditor,
  keptInsertion,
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

const quitDuring = Effect.fnUntraced(function* (save: Effect.Effect<void>) {
  const source = new MemoryWorkspace();
  const { workspace } = yield* open(layerWorkspaceFrom(source));
  yield* workspace.onQuit(save);
  return askToQuit((tasks) => source.trigger("quit", tasks));
});

it.effect("lets Obsidian quit after 3 seconds when a save does not end", () =>
  Effect.gen(function* () {
    const waits = yield* quitDuring(Effect.uninterruptible(Effect.never));
    expect(waits).toHaveLength(1);

    yield* TestClock.adjust("3 seconds");
    yield* Effect.promise(() => waits[0]!);
  }),
);

it.effect("asks Obsidian for no wait when nothing is left to save", () =>
  Effect.gen(function* () {
    const waits = yield* quitDuring(Effect.void);
    expect(waits).toEqual([]);
  }),
);

it("lets Obsidian quit in a later turn when a save fails", async () => {
  await using stack = new AsyncDisposableStack();
  const source = new MemoryWorkspace();
  const fails = Effect.promise(async () => undefined).pipe(
    Effect.andThen(Effect.fail("The disk is full")),
    cannotFail("the test plants a defect"),
  );
  const runtime = buildRuntime(
    Layer.effectDiscard(
      Effect.flatMap(Workspace, (workspace) => workspace.onQuit(fails)),
    ).pipe(Layer.provide(layerWorkspaceFrom(source))),
    stack,
  );
  await runtime.context();

  const nextTurn = yieldToMain().then(() => "next turn");
  const waits = askToQuit((tasks) => source.trigger("quit", tasks));
  const quit = Promise.all(waits).then(() => "quit");

  expect(waits).toHaveLength(1);
  expect(await Promise.race([quit, nextTurn])).toBe("next turn");
  expect(await quit).toBe("quit");
});
