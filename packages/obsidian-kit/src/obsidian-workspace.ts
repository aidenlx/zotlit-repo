import type { ZotLitMenuEvent, ZotLitMenuEvents } from "#menu-events.ts";
import type { ObsidianEventEmitter } from "#obsidian-event-source.ts";
import type { Scope, Stream } from "effect";
import { Context, Deferred, Effect, Layer, Schema } from "effect";
import type {
  Editor,
  MarkdownFileInfo,
  Menu,
  OpenViewState,
  PaneType,
  SplitDirection,
  TAbstractFile,
  TextFileView,
  Tasks,
  TFile,
  Workspace as ObsidianWorkspace,
  WorkspaceLeaf,
  WorkspaceRoot,
} from "obsidian";
import { MarkdownView, View } from "obsidian";

import { logAndContinue } from "@zotlit/plugin-kernel/effect-log.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";

import { loadedTextFileView } from "#live-text.ts";
import { ObsidianApp } from "#obsidian-app.ts";
import {
  obsidianEventSource,
  obsidianListener,
} from "#obsidian-event-source.ts";

export class OpenLinkFailed extends Schema.TaggedError<
  OpenLinkFailed,
  { readonly brand: unique symbol }
>()("OpenLinkFailed", {
  linktext: Schema.String,
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class WorkspaceFileReadFailed extends Schema.TaggedError<
  WorkspaceFileReadFailed,
  { readonly brand: unique symbol }
>()("WorkspaceFileReadFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class RevealLeafFailed extends Schema.TaggedError<
  RevealLeafFailed,
  { readonly brand: unique symbol }
>()("RevealLeafFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const QUIT_LIMIT = "3 seconds";

const causeMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export type WorkspaceSource = Pick<
  ObsidianWorkspace,
  | "activeEditor"
  | "leftSplit"
  | "rightSplit"
  | "getLastOpenFiles"
  | "getMostRecentLeaf"
  | "onLayoutReady"
  | "getActiveFile"
  | "getActiveViewOfType"
  | "getLeavesOfType"
  | "iterateAllLeaves"
  | "updateOptions"
  | "openLinkText"
  | "getLeaf"
  | "getRightLeaf"
  | "createLeafBySplit"
  | "openPopoutLeaf"
  | "moveLeafToPopout"
  | "rootSplit"
  | "setActiveLeaf"
  | "revealLeaf"
  | "trigger"
  | "requestActiveLeafEvents"
  | "readWorkspaceFile"
> &
  ObsidianEventEmitter & { requestSaveLayout(): void };

export function insertionEditor(
  source: Pick<WorkspaceSource, "activeEditor" | "getMostRecentLeaf">,
): MarkdownFileInfo | null {
  const active = source.activeEditor;
  if (active instanceof MarkdownView && active.getMode() !== "source")
    return null;
  if (active) return active;
  const view = source.getMostRecentLeaf()?.view;
  return view instanceof MarkdownView && view.getMode() === "source"
    ? view
    : null;
}

export function holdsInsertion(
  source: Pick<WorkspaceSource, "activeEditor" | "getMostRecentLeaf">,
  target: MarkdownFileInfo,
): boolean {
  if (target instanceof MarkdownView) {
    const { leaf } = target;
    return (
      leaf.view === target &&
      target.getMode() === "source" &&
      source.getMostRecentLeaf(leaf.getContainer()) === leaf
    );
  }
  const current = insertionEditor(source);
  return (
    current !== null &&
    current.editor === target.editor &&
    current.file === target.file
  );
}

export function keptInsertion(
  source: Pick<WorkspaceSource, "activeEditor" | "getMostRecentLeaf">,
  aimed: MarkdownFileInfo | null,
): MarkdownFileInfo | null {
  return aimed && holdsInsertion(source, aimed) ? aimed : null;
}

export type WorkspaceEvent =
  | {
      readonly _tag: "quick-preview";
      readonly file: TFile;
      readonly source: string;
    }
  | { readonly _tag: "file-open"; readonly file: TFile | null }
  | { readonly _tag: "layout-change" }
  | {
      readonly _tag: "active-leaf-change";
      readonly leaf: WorkspaceLeaf | null;
    }
  | { readonly _tag: "css-change" }
  | {
      readonly _tag: "window-open" | "window-close";
      readonly window: Window;
    };

export interface FileMenuOrigin {
  readonly source: string;
  readonly leaf: WorkspaceLeaf | undefined;
}

export interface WorkspaceShape {
  readonly activeView: Effect.Effect<View | null>;
  readonly activeEditor: Effect.Effect<MarkdownFileInfo | null>;
  readonly activeLeaf: Effect.Effect<WorkspaceLeaf | null>;
  readonly insertionEditor: Effect.Effect<MarkdownFileInfo | null>;
  readonly sidebarRoots: Effect.Effect<
    Pick<WorkspaceSource, "leftSplit" | "rightSplit">
  >;
  readonly lastOpenFiles: Effect.Effect<readonly string[]>;
  readonly requestSaveLayout: Effect.Effect<void>;
  /** Obsidian supplies no unregister: an interrupted wait leaves an inert callback. */
  readonly layoutReady: Effect.Effect<void>;
  readonly changes: Stream.Stream<WorkspaceEvent>;
  readonly windows: Effect.Effect<readonly Window[]>;
  /** Every leaf of every window, also one that has not loaded its view yet. */
  readonly leaves: Effect.Effect<readonly WorkspaceLeaf[]>;
  readonly getActiveFile: Effect.Effect<TFile | null>;
  readonly activeMarkdownView: Effect.Effect<MarkdownView | null>;
  readonly markdownViews: Effect.Effect<readonly MarkdownView[]>;
  leavesOfType(type: string): Effect.Effect<readonly WorkspaceLeaf[]>;
  loadedTextView(
    file: TFile,
    exclude?: TextFileView,
  ): Effect.Effect<TextFileView | null>;
  /** The saved layout. `null` when Obsidian has no such private member. */
  readonly readWorkspaceFile: Effect.Effect<unknown, WorkspaceFileReadFailed>;
  /** Applies the registered editor extensions again in the open editors. */
  readonly updateOptions: Effect.Effect<void>;
  /** Delivers the `file-open` and `active-leaf-change` events that Obsidian defers. */
  readonly requestActiveLeafEvents: Effect.Effect<void>;
  openLinkText(
    linktext: string,
    sourcePath: string,
    options?: {
      readonly newLeaf?: PaneType | boolean;
      readonly state?: OpenViewState;
    },
  ): Effect.Effect<void, OpenLinkFailed>;
  getLeaf(newLeaf?: PaneType | boolean): Effect.Effect<WorkspaceLeaf>;
  getRightLeaf(split: boolean): Effect.Effect<WorkspaceLeaf | null>;
  createLeafBySplit(
    leaf: WorkspaceLeaf,
    direction?: SplitDirection,
    before?: boolean,
  ): Effect.Effect<WorkspaceLeaf>;
  openPopoutLeaf(size: {
    readonly width: number;
    readonly height: number;
  }): Effect.Effect<WorkspaceLeaf>;
  moveLeafToPopout(
    leaf: WorkspaceLeaf,
    size: { readonly width: number; readonly height: number },
  ): Effect.Effect<void>;
  readonly rootSplit: Effect.Effect<WorkspaceRoot>;
  revealLeaf(leaf: WorkspaceLeaf): Effect.Effect<void, RevealLeafFailed>;
  setActiveLeaf(
    leaf: WorkspaceLeaf,
    options?: { readonly focus?: boolean },
  ): Effect.Effect<void>;
  trigger(name: string, ...data: unknown[]): Effect.Effect<void>;
  /**
   * A scoped hook. The plugin's own file menu stays in one place: a feature gives
   * its entries as menu segments, which `registerFileMenu` adds.
   */
  onFileMenu<R = never>(
    handler: (
      menu: Menu,
      file: TAbstractFile,
      origin: FileMenuOrigin,
    ) => Effect.Effect<void, never, R>,
  ): Effect.Effect<void, never, R | Scope.Scope>;
  onEditorMenu<R = never>(
    handler: (
      menu: Menu,
      editor: Editor,
      info: MarkdownView | MarkdownFileInfo,
    ) => Effect.Effect<void, never, R>,
  ): Effect.Effect<void, never, R | Scope.Scope>;
  onZotLitMenu<E extends ZotLitMenuEvent, R = never>(
    event: E,
    handler: (
      menu: Menu,
      info: ZotLitMenuEvents[E],
    ) => Effect.Effect<void, never, R>,
  ): Effect.Effect<void, never, R | Scope.Scope>;
  /** The menu of a tab: its ⋯ button and its tab header. */
  onLeafMenu<R = never>(
    handler: (menu: Menu, leaf: WorkspaceLeaf) => Effect.Effect<void, never, R>,
  ): Effect.Effect<void, never, R | Scope.Scope>;
  onEditorChange<R = never>(
    handler: (
      editor: Editor,
      info: MarkdownView | MarkdownFileInfo,
    ) => Effect.Effect<void, never, R>,
  ): Effect.Effect<void, never, R | Scope.Scope>;
  /** Obsidian waits for `save` before it quits, for 3 seconds at most. */
  onQuit<R = never>(
    save: Effect.Effect<void, never, R>,
  ): Effect.Effect<void, never, R | Scope.Scope>;
}

export class Workspace extends Context.Service<Workspace, WorkspaceShape>()(
  "zotlit/obsidian/Workspace",
) {}

export const makeWorkspace = Effect.fnUntraced(function* (
  source: WorkspaceSource,
) {
  const events = yield* obsidianEventSource<WorkspaceEvent>();
  yield* events.listen(source, "file-open", (file: TFile | null) => ({
    _tag: "file-open",
    file,
  }));
  yield* events.listen(source, "layout-change", () => ({
    _tag: "layout-change",
  }));
  yield* events.listen(
    source,
    "active-leaf-change",
    (leaf: WorkspaceLeaf | null) => ({ _tag: "active-leaf-change", leaf }),
  );
  yield* events.listen(source, "css-change", () => ({ _tag: "css-change" }));
  yield* events.listen(
    source,
    "window-open",
    (_win: unknown, window: Window) => ({ _tag: "window-open", window }),
  );
  yield* events.listen(
    source,
    "window-close",
    (_win: unknown, window: Window) => ({ _tag: "window-close", window }),
  );

  const callbackHook = <Args extends unknown[], R>(
    name: string,
    failure: string,
    toEffect: (...args: Args) => Effect.Effect<void, never, R>,
  ) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<R>();
      const run = Effect.runSyncWith(context);
      yield* obsidianListener(source, name, (...args) => {
        run(
          toEffect(...(args as Args)).pipe(
            logAndContinue(failure, "workspace", { event: name }),
          ),
        );
      });
    });

  yield* events.listen(
    source,
    "quick-preview",
    (file: TFile, text: string) => ({
      _tag: "quick-preview",
      file,
      source: text,
    }),
  );

  return Workspace.of({
    activeView: Effect.sync(() => source.getActiveViewOfType(View)).pipe(
      Effect.withSpan("Workspace.activeView"),
    ),
    activeLeaf: Effect.sync(
      () => source.getActiveViewOfType(View)?.leaf ?? null,
    ).pipe(Effect.withSpan("Workspace.activeLeaf")),
    activeEditor: Effect.sync(() => source.activeEditor).pipe(
      Effect.withSpan("Workspace.activeEditor"),
    ),
    insertionEditor: Effect.sync(() => insertionEditor(source)).pipe(
      Effect.withSpan("Workspace.insertionEditor"),
    ),
    windows: Effect.sync(() => {
      const windows = new Set<Window>();
      source.iterateAllLeaves((leaf) => {
        windows.add(leaf.getContainer().win);
      });
      return [...windows];
    }).pipe(Effect.withSpan("Workspace.windows")),
    leaves: Effect.sync(() => {
      const leaves: WorkspaceLeaf[] = [];
      source.iterateAllLeaves((leaf) => {
        leaves.push(leaf);
      });
      return leaves;
    }).pipe(Effect.withSpan("Workspace.leaves")),
    sidebarRoots: Effect.sync(() => ({
      leftSplit: source.leftSplit,
      rightSplit: source.rightSplit,
    })).pipe(Effect.withSpan("Workspace.sidebarRoots")),
    lastOpenFiles: Effect.sync(() => source.getLastOpenFiles()).pipe(
      Effect.withSpan("Workspace.lastOpenFiles"),
    ),
    requestSaveLayout: Effect.sync(() => source.requestSaveLayout()).pipe(
      Effect.withSpan("Workspace.requestSaveLayout"),
    ),
    layoutReady: Effect.callback<void>((resume) => {
      source.onLayoutReady(() => resume(Effect.void));
    }),
    changes: events.stream,
    getActiveFile: Effect.sync(() => source.getActiveFile()),
    activeMarkdownView: Effect.sync(() =>
      source.getActiveViewOfType(MarkdownView),
    ),
    markdownViews: Effect.sync(() =>
      source
        .getLeavesOfType("markdown")
        .flatMap(({ view }) => (view instanceof MarkdownView ? [view] : [])),
    ).pipe(Effect.withSpan("Workspace.markdownViews")),
    leavesOfType: Effect.fn("Workspace.leavesOfType")((type) =>
      Effect.sync(() => source.getLeavesOfType(type)),
    ),
    loadedTextView: Effect.fn("Workspace.loadedTextView")((file, exclude) =>
      Effect.sync(() =>
        loadedTextFileView({ workspace: source }, file, exclude),
      ),
    ),
    readWorkspaceFile: Effect.suspend(() => {
      const read = source.readWorkspaceFile?.bind(source);
      return read === undefined
        ? Effect.succeed(null)
        : Effect.tryPromise({
            try: () => read(),
            catch: (cause) =>
              WorkspaceFileReadFailed.make({
                message: causeMessage(cause),
                cause,
              }),
          });
    }).pipe(Effect.withSpan("Workspace.readWorkspaceFile")),
    updateOptions: Effect.sync(() => source.updateOptions()).pipe(
      Effect.withSpan("Workspace.updateOptions"),
    ),
    requestActiveLeafEvents: Effect.sync(() =>
      source.requestActiveLeafEvents.run(),
    ).pipe(Effect.withSpan("Workspace.requestActiveLeafEvents")),
    openLinkText: Effect.fn("Workspace.openLinkText")(
      (linktext, sourcePath, options = {}) =>
        Effect.tryPromise({
          try: () =>
            source.openLinkText(
              linktext,
              sourcePath,
              options.newLeaf,
              options.state,
            ),
          catch: (cause) =>
            OpenLinkFailed.make({
              linktext,
              message: causeMessage(cause),
              cause,
            }),
        }),
    ),
    getLeaf: Effect.fn("Workspace.getLeaf")((newLeaf) =>
      Effect.sync(() => source.getLeaf(newLeaf)),
    ),
    getRightLeaf: Effect.fn("Workspace.getRightLeaf")((split) =>
      Effect.sync(() => source.getRightLeaf(split)),
    ),
    createLeafBySplit: Effect.fn("Workspace.createLeafBySplit")(
      (leaf, direction, before) =>
        Effect.sync(() => source.createLeafBySplit(leaf, direction, before)),
    ),
    openPopoutLeaf: Effect.fn("Workspace.openPopoutLeaf")((size) =>
      Effect.sync(() => source.openPopoutLeaf({ size })),
    ),
    moveLeafToPopout: Effect.fn("Workspace.moveLeafToPopout")((leaf, size) =>
      Effect.sync(() => void source.moveLeafToPopout(leaf, { size })),
    ),
    rootSplit: Effect.sync(() => source.rootSplit).pipe(
      Effect.withSpan("Workspace.rootSplit"),
    ),
    revealLeaf: Effect.fn("Workspace.revealLeaf")((leaf) =>
      Effect.tryPromise({
        try: () => source.revealLeaf(leaf),
        catch: (cause) =>
          RevealLeafFailed.make({ message: causeMessage(cause), cause }),
      }),
    ),
    setActiveLeaf: Effect.fn("Workspace.setActiveLeaf")((leaf, options = {}) =>
      Effect.sync(() => source.setActiveLeaf(leaf, options)),
    ),
    trigger: Effect.fnUntraced(function* (name, ...data) {
      yield* Effect.sync(() => source.trigger(name, ...data));
    }),
    onFileMenu: Effect.fn("Workspace.onFileMenu")((handler) =>
      callbackHook(
        "file-menu",
        "Menu handler failed",
        (
          ...[menu, file, from, leaf]: [
            Menu,
            TAbstractFile,
            string,
            WorkspaceLeaf | undefined,
          ]
        ) => handler(menu, file, { source: from, leaf }),
      ),
    ),
    onZotLitMenu: Effect.fn("Workspace.onZotLitMenu")((event, handler) =>
      callbackHook(event, "Menu handler failed", handler),
    ),
    onLeafMenu: Effect.fn("Workspace.onLeafMenu")((handler) =>
      callbackHook(
        "leaf-menu",
        "Menu handler failed",
        (menu: Menu, leaf: WorkspaceLeaf) => handler(menu, leaf),
      ),
    ),
    onEditorMenu: Effect.fn("Workspace.onEditorMenu")((handler) =>
      callbackHook(
        "editor-menu",
        "Menu handler failed",
        (menu: Menu, editor: Editor, info: MarkdownView | MarkdownFileInfo) =>
          handler(menu, editor, info),
      ),
    ),
    onEditorChange: Effect.fn("Workspace.onEditorChange")((handler) =>
      callbackHook(
        "editor-change",
        "Editor change handler failed",
        (editor: Editor, info: MarkdownView | MarkdownFileInfo) =>
          handler(editor, info),
      ),
    ),
    onQuit: Effect.fn("Workspace.onQuit")(function* <R>(
      save: Effect.Effect<void, never, R>,
    ) {
      const context = yield* Effect.context<R>();
      yield* obsidianListener(source, "quit", (tasks) => {
        const saved = Deferred.makeUnsafe<void>();
        Effect.runForkWith(context)(
          save.pipe(
            logAndContinue("Save at quit failed", "workspace", {
              event: "quit",
            }),
            Effect.ensuring(Deferred.succeed(saved, undefined)),
          ),
        );
        if (Deferred.isDoneUnsafe(saved)) return;
        (tasks as Tasks).add(() =>
          Effect.runPromiseWith(context)(
            Deferred.await(saved).pipe(
              Effect.timeoutOption(QUIT_LIMIT),
              // In the turn of the quit event, Obsidian cannot close its window.
              Effect.andThen(Effect.promise(() => yieldToMain())),
            ),
          ),
        );
      });
    }),
  });
});

export const layerWorkspaceFrom = (
  source: WorkspaceSource,
): Layer.Layer<Workspace> => Layer.effect(Workspace, makeWorkspace(source));

export interface WorkspaceEventHost {
  readonly workspace: Pick<ObsidianWorkspace, "trigger">;
}

export function workspaceTrigger(
  workspace: Pick<WorkspaceShape, "trigger">,
  run: (effect: Effect.Effect<void>) => void,
): Pick<ObsidianWorkspace, "trigger"> {
  return { trigger: (name, ...data) => run(workspace.trigger(name, ...data)) };
}

export const layerWorkspace: Layer.Layer<Workspace, never, ObsidianApp> =
  Layer.effect(
    Workspace,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      return yield* makeWorkspace(app.workspace);
    }),
  );
