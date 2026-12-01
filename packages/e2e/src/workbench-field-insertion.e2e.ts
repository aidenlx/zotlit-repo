import { describe, expect, it } from "vitest";

import { annotationItem, booksProfile, reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";
import type { CodeMirrorElement } from "./page-notes-types.ts";

describe.skipIf(!reachable)("Workbench field insertion", () => {
  registerEndToEndRunHooks();
  it("maps the last caret through a document change, saves the insertion and rejects a removed target", async () => {
    const path = "templates/Field insertion.md";
    const source = `---
id: ins3Ar6Gv8Ta
name: Field insertion
contract: 2
version: 1.0.0
filename: paper
language: liquid
---
A stable note.
--- zotlit:annotation ---
Annotation.`;
    const result = await obRun(
      run.vaultId,
      async ({ app, page }, { path, source }) => {
        await using cleanup = new AsyncDisposableStack();
        const file = cleanup.adopt(await app.vault.create(path, source), (f) =>
          app.vault.delete(f),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
          l.detach(),
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path, tab: "note" },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        const view =
          leaf.view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
        const canInsert = () => view.registry.get(view.fields.canInsert);
        const snippet = "{{ zt.title }}";
        const noCaret =
          view.insertField(snippet) === false && view.getViewData() === source;
        const editor = () =>
          view.contentEl.querySelector<CodeMirrorElement>(
            '[role="tabpanel"]:not([hidden]) .cm-content',
          )?.cmTile?.root.view;
        const note = await page.until("the note editor", () => {
          const cm = editor();
          return cm?.state.doc.toString().includes("A stable note.")
            ? cm
            : null;
        });
        note.focus();
        note.dispatch({ selection: { anchor: 3 } });
        await page.until("the caret enables field insertion", canInsert);
        view.controller.setReadOnly(true);
        const readOnly = !canInsert() && !view.insertField(snippet);
        view.controller.setReadOnly(false);
        await page.until("editable again", canInsert);
        const external = source.replace(
          "name: Field insertion",
          "name: A considerably longer title",
        );
        view.setViewData(external, false);
        const stayedFocused = note.hasFocus;
        const sidebarButton = cleanup.adopt(
          view.contentEl.ownerDocument.body.createEl("button"),
          (b) => b.remove(),
        );
        sidebarButton.focus();
        const inserted = view.insertField(snippet);
        const expected = external.replace(
          "A stable note.",
          "A s{{ zt.title }}table note.",
        );
        await page.until(
          "the insertion to restore focus to the originating editor",
          () => note.hasFocus,
        );
        const returned = app.workspace.activeLeaf === leaf;
        await view.save();
        const saved = await app.vault.read(file);
        view.controller.undo();
        const undone = view.getViewData() === external;
        view.controller.setManifestKey("language", "eta");
        const engine = view.fieldInsertion().engine;
        view.controller.undo();
        view.change.setTab("name");
        const filename = await page.until("the filename editor", () => {
          const cm = editor();
          return cm?.state.doc.toString() === "paper" ? cm : null;
        });
        filename.focus();
        filename.dispatch({ selection: { anchor: 2 } });
        await page.until(
          "remembered filename target",
          () => view.insertTarget?.slice === "filename",
        );
        const removed = external.replace("filename: paper\n", "");
        view.setViewData(removed, false);
        const refused =
          !view.insertField(snippet) && view.getViewData() === removed;
        return {
          noCaret,
          readOnly,
          stayedFocused,
          inserted,
          returned,
          savedRight: saved === expected,
          undone,
          engine,
          refused,
        };
      },
      { path, source },
      { timeoutMs: 30000 },
    );
    expect(result).toEqual({
      noCaret: true,
      readOnly: true,
      stayedFocused: true,
      inserted: true,
      returned: true,
      savedRight: true,
      undone: true,
      engine: "eta",
      refused: true,
    });
  });

  it("gives the search of the Fields popover the focus when the fields come after the Item is chosen", async () => {
    const shown = await obRun(
      run.vaultId,
      async ({ app, page }, { path, item, label }) => {
        await using cleanup = new AsyncDisposableStack();
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
          l.detach(),
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        const view =
          leaf.view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
        const doc = view.contentEl.doc;
        const action = await page.until("the Fields action", () =>
          view.containerEl.querySelector<HTMLElement>(
            `.view-action[aria-label="${label}"]`,
          ),
        );
        page.press(action, "the Fields action");
        const popover = await page.until("the Fields popover", () =>
          page.fieldsPopover(view),
        );
        const search = () =>
          popover.querySelector<HTMLInputElement>('input[type="search"]');
        const pin = popover.querySelector<HTMLElement>("[data-part=pin]");
        const before = {
          search: search() !== null,
          pin: doc.activeElement === pin,
        };
        view.setItem(item);
        await page.until(
          "focus in the popover's search field",
          () => search() !== null && doc.activeElement === search(),
          10000,
        );
        return before;
      },
      {
        path: `templates/${booksProfile.document}`,
        item: { id: annotationItem.key, title: annotationItem.title },
        label: run.m.workbench_view_fields(),
      },
    );
    expect(shown).toEqual({ search: false, pin: true });
  });
});
