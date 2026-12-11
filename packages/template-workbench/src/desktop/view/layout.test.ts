import type { WorkbenchModel } from "#obsidian/workbench-ui/index.tsx";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type { WorkspaceLeaf } from "obsidian";
import { vi } from "vitest";

import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { makeAtomRegistry } from "@zotlit/plugin-kernel/atom-registry.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { findWorkbenchLayout, openWorkbenchLayout } from "./layout.ts";
import {
  TEMPLATE_WORKBENCH_VIEW_TYPE,
  TemplateWorkbenchView,
} from "./view.tsx";

import { EXPLORER_VIEW_TYPE } from "#desktop/data-explorer/view.tsx";
import { INITIAL_PANELS } from "#obsidian/workbench-ui/index.tsx";

type Container = ReturnType<WorkspaceLeaf["getContainer"]>;
const container = () =>
  stubService<Container>("WorkspaceContainer", { focus: vi.fn() });

function setup() {
  const rootSplit = container();
  const editors: WorkspaceLeaf[] = [];
  const explorers: WorkspaceLeaf[] = [];
  const registry = makeAtomRegistry();
  const moves = new WeakMap<WorkspaceLeaf, (next: Container) => void>();
  const leaf = (at: Container, view?: TemplateWorkbenchView) => {
    let held = at;
    const made: WorkspaceLeaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
      group: null,
      getContainer: () => held,
      setGroupMember: vi.fn(),
      setViewState: vi.fn(async () => {}),
      ...(view ? { view } : {}),
    });
    moves.set(made, (next) => {
      held = next;
    });
    return made;
  };
  const editor = (
    file: string | null,
    at: Container = rootSplit,
    defaultProfile = false,
  ) => {
    const view = Object.create(
      TemplateWorkbenchView.prototype,
    ) as TemplateWorkbenchView;
    const workbench: Pick<WorkbenchModel, "panels"> = {
      panels: Atom.make(INITIAL_PANELS),
    };
    const made = leaf(at, view);
    Object.defineProperties(view, {
      leaf: { value: made },
      file: { value: file === null ? null : { path: file } },
      isDefaultProfile: { value: defaultProfile },
      registry: { value: registry },
      workbench: { value: workbench },
      onResize: { value: vi.fn() },
    });
    editors.push(made);
    return view;
  };
  const moveLeafToPopout = vi.fn((moved: WorkspaceLeaf) =>
    Effect.suspend(() => Effect.fromNullishOr(moves.get(moved))).pipe(
      Effect.map((move) => move(container())),
      cannotFail("Each leaf of this fixture records how it moves"),
    ),
  );
  const createLeafBySplit = vi.fn((beside: WorkspaceLeaf) =>
    Effect.sync(() => {
      const made = leaf(beside.getContainer());
      explorers.push(made);
      return made;
    }),
  );
  const revealLeaf = vi.fn((_leaf: WorkspaceLeaf) => Effect.void);
  const setActiveLeaf = vi.fn((_leaf: WorkspaceLeaf) => Effect.void);
  const workspace = stubService<Workspace["Service"]>("Workspace", {
    rootSplit: Effect.succeed(rootSplit),
    leavesOfType: (type) =>
      Effect.sync(() =>
        type === TEMPLATE_WORKBENCH_VIEW_TYPE
          ? [...editors]
          : type === EXPLORER_VIEW_TYPE
            ? [...explorers]
            : [],
      ),
    moveLeafToPopout,
    createLeafBySplit,
    revealLeaf,
    setActiveLeaf,
  });
  const run = <A, E>(effect: Effect.Effect<A, E, Workspace>) =>
    Effect.provideService(effect, Workspace, workspace);
  const panels = (view: TemplateWorkbenchView) =>
    registry.get(view.workbench.panels);
  return {
    rootSplit,
    editor,
    run,
    panels,
    moveLeafToPopout,
    createLeafBySplit,
    revealLeaf,
    setActiveLeaf,
  };
}

describe("the dedicated workbench window", () => {
  it.effect(
    "moves an editor out of the main window once when two opens run at once, and shows both panels with no explorer beside it",
    () =>
      Effect.gen(function* () {
        const test = setup();
        const view = test.editor("templates/zotlit-profile.paper.md");
        yield* test.run(
          Effect.all([openWorkbenchLayout(view), openWorkbenchLayout(view)], {
            concurrency: "unbounded",
          }),
        );
        expect(test.moveLeafToPopout).toHaveBeenCalledOnce();
        expect(test.createLeafBySplit).not.toHaveBeenCalled();
        expect(view.leaf.getContainer()).not.toBe(test.rootSplit);
        expect(test.panels(view)).toMatchObject({
          preview: { shown: true },
        });
        expect(test.setActiveLeaf).toHaveBeenLastCalledWith(view.leaf, {
          focus: true,
        });
      }),
  );

  it.effect(
    "reveals the Profile's open workbench window instead of moving a second editor",
    () =>
      Effect.gen(function* () {
        const test = setup();
        const path = "templates/zotlit-profile.paper.md";
        const opened = test.editor(path, container());
        const second = test.editor(path);
        yield* test.run(openWorkbenchLayout(second));
        expect(test.moveLeafToPopout).not.toHaveBeenCalled();
        expect(test.revealLeaf).toHaveBeenCalledWith(opened.leaf);
        expect(test.panels(opened)).toMatchObject({
          preview: { shown: true },
        });
        expect(test.panels(second)).toMatchObject({
          preview: { shown: false },
        });
      }),
  );

  it.effect(
    "finds the editor of a Profile in a window of its own, not one in the main window",
    () =>
      Effect.gen(function* () {
        const test = setup();
        const path = "templates/zotlit-profile.paper.md";
        test.editor(path);
        const beforePopout = yield* test.run(
          findWorkbenchLayout({ file: path, defaultProfile: false }),
        );
        expect(beforePopout).toBeNull();
        const popout = test.editor(path, container());
        const draft = test.editor(null, container(), true);
        const pathLayout = yield* test.run(
          findWorkbenchLayout({ file: path, defaultProfile: false }),
        );
        expect(pathLayout).toBe(popout);
        const otherPathLayout = yield* test.run(
          findWorkbenchLayout({
            file: "templates/zotlit-profile.books.md",
            defaultProfile: false,
          }),
        );
        expect(otherPathLayout).toBeNull();
        const draftLayout = yield* test.run(
          findWorkbenchLayout({ file: null, defaultProfile: true }),
        );
        expect(draftLayout).toBe(draft);
      }),
  );
});
