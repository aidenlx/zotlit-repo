import { access } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { e2eVaultPath, reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Run Vault Guard", () => {
  registerEndToEndRunHooks();

  const path = "Left by a failed case.md";
  const shown = () =>
    obRun(
      run.vaultId,
      ({ app, page }, { path }) => ({
        tab: page.openTabs().some(({ name }) => name === `markdown ${path}`),
        file: app.vault.getFileByPath(path) !== null,
        sidebarViews: app.workspace
          .getLeavesOfType("zotero-annotation-view")
          .filter((leaf) => leaf.getRoot() === app.workspace.rightSplit).length,
      }),
      { path },
    );
  const left: Awaited<ReturnType<typeof shown>>[] = [];

  it.fails("fails after it opens a tab with unsaved text on a new file and a sidebar view", async () => {
    left.push(await shown());
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const file = await app.vault.create(path, "");
        await app.workspace.getLeaf("tab").openFile(file);
        app.workspace.activeEditor!.editor!.setValue("Unsaved text");
        await app.workspace
          .getRightLeaf(true)!
          .setViewState({ type: "zotero-annotation-view" });
      },
      { path },
    );
    left.push(await shown());
    throw new Error("The case fails here");
  });

  it("starts the next case with neither the tab, the file nor the sidebar view", async () => {
    const [before] = left;
    expect(left).toEqual([
      { tab: false, file: false, sidebarViews: before!.sidebarViews },
      { tab: true, file: true, sidebarViews: before!.sidebarViews + 1 },
    ]);
    expect(await shown()).toEqual(before);
  });

  const note = { from: "Scan target.md", to: "Moved by a failed case.md" };
  const rename = (from: string, to: string) =>
    obRun(
      run.vaultId,
      ({ app }, { from, to }) =>
        app.vault.rename(app.vault.getFileByPath(from)!, to),
      { from, to },
    );

  let replaced = false;

  it.fails("fails after it moves a Fixture note and creates a new note at the old path", async () => {
    await rename(note.from, note.to);
    await obRun(
      run.vaultId,
      async ({ app }, { from }) => {
        await app.vault.create(from, "A new note");
      },
      note,
    );
    replaced = true;
    throw new Error("The case fails here");
  });

  it("keeps the moved Fixture note when its old path has a new note", async () => {
    expect(replaced).toBe(true);
    await access(join(e2eVaultPath, note.to));
    await obRun(
      run.vaultId,
      ({ app }, { from }) => app.vault.delete(app.vault.getFileByPath(from)!),
      note,
    );
    await rename(note.to, note.from);
  });
});
