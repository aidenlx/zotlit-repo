import { Deferred, Effect } from "effect";
import type { ViewState, WorkspaceLeaf } from "obsidian";

import type { RevealLeafFailed } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";

import {
  TEMPLATE_WORKBENCH_VIEW_TYPE,
  TemplateWorkbenchView,
} from "./view.tsx";

import { inLayoutTurn } from "#core/editor/layout-turn.ts";
import { ObsidianViewFailed } from "#obsidian/editor/errors.ts";
import { showPreview } from "#obsidian/workbench-ui/index.tsx";

type ProfileSource = { file: string | null; defaultProfile: boolean };

type WorkbenchLayoutError = ObsidianViewFailed | RevealLeafFailed;

const editorOpenings = new WeakMap<
  TemplateWorkbenchView,
  Deferred.Deferred<void, WorkbenchLayoutError>
>();

export const viewCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => ObsidianViewFailed.make({ cause }),
  });

export const setLeafState = (leaf: WorkspaceLeaf, state: ViewState) =>
  viewCall(() => leaf.setViewState(state));

export const WORKBENCH_WINDOW = { width: 1440, height: 900 } as const;

export const findWorkbenchLayout = Effect.fn(
  "TemplateWorkbench.findWorkbenchLayout",
)(function* (source: ProfileSource, requesting?: TemplateWorkbenchView) {
  const workspace = yield* Workspace;
  const rootSplit = yield* workspace.rootSplit;
  for (const leaf of yield* workspace.leavesOfType(
    TEMPLATE_WORKBENCH_VIEW_TYPE,
  )) {
    if (leaf.getContainer() === rootSplit) continue;
    if (!(leaf.view instanceof TemplateWorkbenchView)) {
      const state = leaf.view.getState();
      if (
        state.file !== source.file &&
        !(source.defaultProfile && (state.defaultDraft || state.file))
      )
        continue;
      yield* viewCall(() => leaf.loadIfDeferred());
    }
    const candidate = leaf.view;
    if (!(candidate instanceof TemplateWorkbenchView)) continue;
    if (
      candidate === requesting ||
      (source.defaultProfile && candidate.isDefaultProfile) ||
      (source.file !== null && candidate.file?.path === source.file)
    )
      return candidate;
  }
  return null;
});

export const openWorkbenchLayout = (
  editor: TemplateWorkbenchView,
): Effect.Effect<void, WorkbenchLayoutError, Workspace> =>
  Effect.uninterruptibleMask((restore) => {
    const pending = editorOpenings.get(editor);
    if (pending) return restore(Deferred.await(pending));
    const opening = Deferred.makeUnsafe<void, WorkbenchLayoutError>();
    editorOpenings.set(editor, opening);
    return restore(inLayoutTurn(arrangeWorkbench(editor))).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          editorOpenings.delete(editor);
        }).pipe(Effect.andThen(Deferred.done(opening, exit))),
      ),
    );
  });

const arrangeWorkbench = Effect.fn("TemplateWorkbench.arrangeWorkbench")(
  function* (editor: TemplateWorkbenchView) {
    const workspace = yield* Workspace;
    const existing = yield* findWorkbenchLayout(
      {
        file: editor.file?.path ?? null,
        defaultProfile: editor.isDefaultProfile,
      },
      editor,
    );
    if (existing && existing !== editor) {
      if (editor.file && !existing.file && existing.isDefaultProfile) {
        yield* setLeafState(existing.leaf, {
          type: TEMPLATE_WORKBENCH_VIEW_TYPE,
          state: {
            ...existing.getState(),
            file: editor.file.path,
            defaultDraft: false,
          },
        });
      }
      yield* showWorkbench(existing);
      return;
    }
    const container = editor.leaf.getContainer();
    const otherEditor = (yield* workspace.leavesOfType(
      TEMPLATE_WORKBENCH_VIEW_TYPE,
    )).some(
      (leaf) => leaf !== editor.leaf && leaf.getContainer() === container,
    );
    if (
      container === (yield* workspace.rootSplit) ||
      (otherEditor && existing !== editor)
    ) {
      yield* workspace.moveLeafToPopout(editor.leaf, WORKBENCH_WINDOW);
      editor.onResize();
    }
    yield* showWorkbench(editor);
  },
);

const showWorkbench = Effect.fn("TemplateWorkbench.showWorkbench")(function* (
  editor: TemplateWorkbenchView,
) {
  editor.registry.update(editor.workbench.panels, (panels) =>
    showPreview(true)(panels),
  );
  const workspace = yield* Workspace;
  yield* workspace.revealLeaf(editor.leaf);
  yield* workspace.setActiveLeaf(editor.leaf, { focus: true });
  editor.leaf.getContainer().focus();
});
