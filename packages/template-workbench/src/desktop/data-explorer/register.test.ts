import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import type { App, PluginManifest, View, WorkspaceLeaf } from "obsidian";
import { describe, expect, vi } from "vitest";

import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  openTemplateDataExplorer,
  registerTemplateDataExplorer,
} from "./register.ts";

import { makeExplorerHost } from "#__fixtures__/data-explorer.ts";

function workspace(members: {
  leaves?: (type: string) => WorkspaceLeaf[];
  getLeaf?: (pane: unknown) => WorkspaceLeaf;
  getRightLeaf?: (split: boolean) => WorkspaceLeaf | null;
  revealLeaf?: (leaf: WorkspaceLeaf) => void;
}) {
  return Effect.provideService(
    Workspace,
    stubService<Workspace["Service"]>("Workspace", {
      leavesOfType: (type) => Effect.sync(() => members.leaves?.(type) ?? []),
      ...(members.getLeaf && {
        getLeaf: (pane) => Effect.sync(() => members.getLeaf!(pane)),
      }),
      ...(members.getRightLeaf && {
        getRightLeaf: (split) =>
          Effect.sync(() => members.getRightLeaf!(split)),
      }),
      ...(members.revealLeaf && {
        revealLeaf: (leaf) => Effect.sync(() => members.revealLeaf!(leaf)),
      }),
    }),
  );
}

describe("Explorer entry point", () => {
  it.effect(
    "opens the standalone Explorer in the sidebar, never an editor's panel",
    () =>
      Effect.gen(function* () {
        const editorSetViewState = vi.fn();
        const editor = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
          group: "native-group",
          pinned: false,
          setViewState: editorSetViewState,
        });
        const setViewState = vi.fn(async () => {});
        const created = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
          setViewState,
        });
        const getRightLeaf = vi.fn(() => created);
        const revealLeaf = vi.fn();
        yield* openTemplateDataExplorer().pipe(
          workspace({
            leaves: (type) =>
              type === "zotlit-template-workbench" ? [editor] : [],
            getRightLeaf,
            revealLeaf,
          }),
        );
        expect(editorSetViewState).not.toHaveBeenCalled();
        expect(revealLeaf).not.toHaveBeenCalledWith(editor);
        expect(getRightLeaf).toHaveBeenCalledWith(true);
        expect(setViewState).toHaveBeenCalledWith({
          type: "zotlit-template-data-explorer",
          active: true,
          state: undefined,
        });
        expect(revealLeaf).toHaveBeenCalledWith(created);
      }),
  );
});

it.effect(
  "opens an explicit Item in an unlinked unpinned Explorer and preserves other groups",
  () =>
    Effect.gen(function* () {
      const groupedSetViewState = vi.fn();
      const pinnedSetViewState = vi.fn();
      const standaloneSetViewState = vi.fn(async () => {});
      const grouped = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        group: "other-workbench",
        pinned: false,
        setViewState: groupedSetViewState,
      });
      const pinned = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        group: null,
        pinned: true,
        setViewState: pinnedSetViewState,
      });
      const standalone = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        group: null,
        pinned: false,
        setViewState: standaloneSetViewState,
      });
      const revealLeaf = vi.fn();
      const getRightLeaf = vi.fn(() => null);
      yield* openTemplateDataExplorer({ itemIndexedKey: "PAPER002" }).pipe(
        workspace({
          leaves: () => [grouped, pinned, standalone],
          getRightLeaf,
          revealLeaf,
        }),
      );
      expect(standaloneSetViewState).toHaveBeenCalledWith({
        type: "zotlit-template-data-explorer",
        active: true,
        state: { itemIndexedKey: "PAPER002" },
      });
      expect(groupedSetViewState).not.toHaveBeenCalled();
      expect(pinnedSetViewState).not.toHaveBeenCalled();
      expect(getRightLeaf).not.toHaveBeenCalled();
      expect(revealLeaf).toHaveBeenCalledWith(standalone);
    }),
);

it.effect(
  "creates an explicit Explorer instead of replacing a pinned or grouped pane",
  () =>
    Effect.gen(function* () {
      const existingSetViewState = vi.fn();
      const createdSetViewState = vi.fn(async () => {});
      const existing = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        group: "saved-group",
        pinned: true,
        setViewState: existingSetViewState,
      });
      const created = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        setViewState: createdSetViewState,
      });
      const getRightLeaf = vi.fn(() => created);
      yield* openTemplateDataExplorer({ itemIndexedKey: "PAPER002" }).pipe(
        workspace({
          leaves: () => [existing],
          getRightLeaf,
          revealLeaf: vi.fn(),
        }),
      );
      expect(getRightLeaf).toHaveBeenCalledWith(true);
      expect(existingSetViewState).not.toHaveBeenCalled();
      expect(createdSetViewState).toHaveBeenCalledWith(
        expect.objectContaining({
          state: { itemIndexedKey: "PAPER002" },
        }),
      );
    }),
);

it.effect("opens one Explorer when two opens run at once", () =>
  Effect.gen(function* () {
    const leaves: WorkspaceLeaf[] = [];
    const loaded = Promise.withResolvers<void>();
    const asked = Deferred.makeUnsafe<void>();
    const getRightLeaf = vi.fn(() => {
      Deferred.doneUnsafe(asked, Exit.void);
      const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        group: null,
        pinned: false,
        setViewState: vi.fn(async () => {
          await loaded.promise;
          leaves.push(leaf);
        }),
      });
      return leaf;
    });
    const opens = yield* Effect.forkChild(
      Effect.all([openTemplateDataExplorer(), openTemplateDataExplorer()], {
        concurrency: "unbounded",
      }).pipe(
        workspace({ leaves: () => leaves, getRightLeaf, revealLeaf: vi.fn() }),
      ),
    );
    yield* Deferred.await(asked);
    loaded.resolve();
    yield* Fiber.join(opens);
    expect(getRightLeaf).toHaveBeenCalledOnce();
    expect(leaves).toHaveLength(1);
  }),
);

it.effect.each(["tab"] as const)(
  "puts the Explorer in a new %s the link names, leaving the sidebar one alone",
  (paneType) =>
    Effect.gen(function* () {
      const sidebarSetViewState = vi.fn();
      const createdSetViewState = vi.fn(async () => {});
      const sidebar = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        group: null,
        pinned: false,
        setViewState: sidebarSetViewState,
      });
      const created = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
        setViewState: createdSetViewState,
      });
      const getLeaf = vi.fn(() => created);
      const getRightLeaf = vi.fn(() => null);
      const revealLeaf = vi.fn();
      yield* openTemplateDataExplorer(
        { itemIndexedKey: "PAPER002" },
        { paneType },
      ).pipe(
        workspace({
          leaves: () => [sidebar],
          getLeaf,
          getRightLeaf,
          revealLeaf,
        }),
      );
      expect(getLeaf).toHaveBeenCalledExactlyOnceWith(paneType);
      expect(getRightLeaf).not.toHaveBeenCalled();
      expect(sidebarSetViewState).not.toHaveBeenCalled();
      expect(createdSetViewState).toHaveBeenCalledWith({
        type: "zotlit-template-data-explorer",
        active: true,
        state: { itemIndexedKey: "PAPER002" },
      });
      expect(revealLeaf).toHaveBeenCalledWith(created);
    }),
);

describe("a leaf that an older version saved", () => {
  const target = {
    itemIndexedKey: "PAPER234",
    anchorAnnotationKey: "ANNT2345",
    root: "annotation",
  };
  it.each([
    {
      shape: "an editor's Fields pane",
      saved: {
        ...target,
        collapsedSections: ["record"],
        sourceFile: "profiles/paper.md",
      },
      current: { ...target, collapsedSections: ["record"] },
    },
    {
      shape: "the All fields view mode",
      saved: { ...target, variant: "all", sourceFile: "profiles/paper.md" },
      current: { ...target, collapsedSections: [] },
    },
    {
      shape: "the Simple view mode",
      saved: { ...target, variant: "simple" },
      current: { ...target, collapsedSections: [] },
    },
  ])(
    "restores $shape as a standalone Explorer on its own Item",
    async ({ saved, current }) => {
      const host = await makeExplorerHost({
        read: async () => ({ kind: "data", data: { text: "Evidence" } }),
      });
      await using cleanup = new AsyncDisposableStack();
      cleanup.defer(() => host.close());
      const views = new Map<string, (leaf: WorkspaceLeaf) => View>();
      registerTemplateDataExplorer(
        stubService<Parameters<typeof registerTemplateDataExplorer>[0]>(
          "Plugin",
          {
            registerView: (type, create) => void views.set(type, create),
            addCommand: (command) => command,
            manifest: stubService<PluginManifest>("PluginManifest", {
              version: "0.0.0",
            }),
          },
        ),
        stubService<Parameters<typeof registerTemplateDataExplorer>[1]>(
          "ExplorerDeps",
          { registry: host.registry },
        ),
      );
      const restore = async (state: object, group: string | null) => {
        const view = views.get("zotlit-template-data-explorer")!(
          stubService<WorkspaceLeaf & { app: App }>("WorkspaceLeaf", {
            app: stubService<App>("App", {}),
            group,
            updateHeader: () => {},
          }),
        );
        cleanup.defer(() => view.unload());
        await view.setState(state, { history: false });
        return view;
      };
      const old = await restore(saved, "editor-group");
      const now = await restore(current, null);
      expect(old.getState()).toEqual(current);
      expect(old.getEphemeralState()).toEqual(now.getEphemeralState());
      expect(old.getDisplayText()).toBe(now.getDisplayText());
    },
  );
});
