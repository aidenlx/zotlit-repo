import type { View } from "obsidian";
import { describe, expect, it } from "vitest";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import { withWorkbenchSurfaces } from "./workbench-surfaces.ts";

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("keeps two Workbenches for one Profile in sync without sharing their history", async () => {
    const path = "templates/Source exchange profile.md";
    const source = `---
id: source-exchange
name: Source exchange
version: 1.0.0
contract: 2
language: liquid
filename: source-exchange
---
A stable note.
--- zotlit:annotation ---
Annotation.
`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          const file = app.vault.getFileByPath(path);
          if (file) await app.vault.delete(file);
        },
        { path },
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app }, { path, source }) => {
        const file = await app.vault.create(path, source);
        for (const place of ["tab", "split"] as const) {
          const leaf = app.workspace.getLeaf(place);
          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { file: file.path },
            active: true,
          });
        }
      },
      { path, source },
    );
    await withWorkbenchSurfaces(
      run.vaultId,
      obRunUntil(
        run.vaultId,
        ({ app }, { path, source }) => {
          const views = app.workspace
            .getLeavesOfType("zotlit-template-workbench")
            .map(
              (leaf) =>
                leaf.view as View & {
                  file: { path: string } | null;
                  getViewData(): string;
                },
            )
            .filter((view) => view.file?.path === path);
          return (
            views.length === 2 &&
            views.every((view) => view.getViewData() === source)
          );
        },
        { path, source },
        { what: "two Workbenches for the Source exchange Profile" },
      ),
    );

    const result = await obRun(
      run.vaultId,
      ({ app }, { path, source }) => {
        const views = app.workspace
          .getLeavesOfType("zotlit-template-workbench")
          .map(
            (leaf) =>
              leaf.view as View & {
                file: { path: string } | null;
                getViewData(): string;
                clear(): void;
                controller: {
                  setManifestKey(key: string, value: string): void;
                  undo(): boolean;
                  redo(): boolean;
                };
              },
          )
          .filter((view) => view.file?.path === path);
        const first = views[0]!;
        const second = views[1]!;
        first.controller.setManifestKey("name", "Shared edit");
        const edited = source.replace(
          "name: Source exchange",
          "name: Shared edit",
        );
        const afterEdit = views.map((view) => view.getViewData());
        const undone = second.controller.undo();
        const afterUndo = views.map((view) => view.getViewData());
        const redone = second.controller.redo();
        const afterRedo = views.map((view) => view.getViewData());
        first.clear();
        return {
          distinctControllers: first.controller !== second.controller,
          edited,
          afterEdit,
          undone,
          afterUndo,
          redone,
          afterRedo,
          afterClear: views.map((view) => view.getViewData()),
        };
      },
      { path, source },
    );

    expect(result).toEqual({
      distinctControllers: true,
      edited: source.replace("name: Source exchange", "name: Shared edit"),
      afterEdit: [
        source.replace("name: Source exchange", "name: Shared edit"),
        source.replace("name: Source exchange", "name: Shared edit"),
      ],
      undone: true,
      afterUndo: [source, source],
      redone: true,
      afterRedo: [
        source.replace("name: Source exchange", "name: Shared edit"),
        source.replace("name: Source exchange", "name: Shared edit"),
      ],
      afterClear: [
        "",
        source.replace("name: Source exchange", "name: Shared edit"),
      ],
    });
  });
});
