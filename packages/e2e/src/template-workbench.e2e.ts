import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { WorkspaceRoot } from "obsidian";
import { describe, expect, it } from "vitest";

import { LIBRARIES } from "@zotlit/scripts/fixture";

import {
  annotationItem,
  attachmentAnnotations,
  booksProfile,
  booksProfileTargetItem,
  createTargetItem,
  reachable,
  targetItem,
} from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import * as suite from "./e2e-run-suite-helpers.ts";
import { cli, obRun, obRunUntil } from "./obsidian-cli.ts";
import type { CodeMirrorElement } from "./page-notes-types.ts";
import { e2eResultsDir } from "./results-dir.ts";
import { withWorkbenchSurfaces } from "./workbench-surfaces.ts";

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("opens the Workbench in its own window from a Profile and a note, and reveals it again", async () => {
    const path = `templates/${booksProfile.document}`;
    const notePath = "Workbench entry.md";
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { path, notePath }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          for (const leaf of app.workspace.getLeavesOfType("markdown")) {
            const file = leaf.view.getState().file;
            if (file === path || file === notePath) leaf.detach();
          }
          const note = app.vault.getFileByPath(notePath);
          if (note) await app.vault.delete(note);
        },
        { path, notePath },
      ),
    );
    const surfaces = () =>
      obRun(
        run.vaultId,
        ({ app }) =>
          app.workspace
            .getLeavesOfType("zotlit-template-workbench")
            .map((leaf) => ({
              file: (leaf.view.getState().file as string | null) ?? null,
              window: leaf.getContainer().win === window ? "main" : "popout",
              marked: leaf.view.containerEl.hasAttribute("data-e2e-first"),
            })),
        undefined,
      );
    const opened = (file: string, what: string) =>
      withWorkbenchSurfaces(
        run.vaultId,
        obRunUntil(
          run.vaultId,
          ({ page }, { file }) => {
            const view = page.workbench({ path: file });
            return (
              !!view &&
              view.leaf.getContainer().win !== window &&
              !!page.previewPanel(view)
            );
          },
          { file },
          { what },
        ),
      );

    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-template-workbench");
      },
      { path },
    );
    await opened(path, "the Books Profile's Workbench window");
    await obRun(
      run.vaultId,
      ({ page }, { path }) => {
        page
          .workbench({ path })!
          .containerEl.setAttribute("data-e2e-first", "");
      },
      { path },
    );

    await obRun(
      run.vaultId,
      ({ app }, { path }) => {
        const markdown = app.workspace
          .getLeavesOfType("markdown")
          .find((leaf) => leaf.view.getState().file === path)!;
        app.workspace.setActiveLeaf(markdown, { focus: true });
        app.commands.executeCommandById("zotlit:open-template-workbench");
      },
      { path },
    );
    await opened(path, "the Books Profile's Workbench window, again");
    expect(
      (await surfaces()).filter((surface) => surface.file === path),
    ).toEqual([{ file: path, window: "popout", marked: true }]);

    await obRun(
      run.vaultId,
      async ({ app }, { notePath, key }) => {
        const note = await app.vault.create(
          notePath,
          `---\nzotero-key: ${key}\n---\n# Workbench entry`,
        );
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(note);
        app.workspace.setActiveLeaf(leaf, { focus: true });
      },
      { notePath, key: targetItem.key },
    );
    await obRunUntil(
      run.vaultId,
      ({ app }, { notePath }) => {
        if (app.workspace.getActiveFile()?.path !== notePath) return true;
        app.commands.executeCommandById("zotlit:open-template-workbench");
        return false;
      },
      { notePath },
      { what: "Open template workbench to run on the Literature Note" },
    );
    await withWorkbenchSurfaces(
      run.vaultId,
      obRunUntil(
        run.vaultId,
        ({ page }, { notePath }) => {
          const view = page.workbench({ originatingNote: notePath });
          return (
            view?.originatingNote?.path === notePath &&
            view.leaf.getContainer().win !== window &&
            !!page.previewPanel(view)
          );
        },
        { notePath },
        { what: "the note's Profile in a Workbench window" },
      ),
    );

    const all = await surfaces();
    expect(all.every((surface) => surface.window === "popout")).toBe(true);
    expect(new Set(all.map((surface) => surface.file)).size).toBe(all.length);
  });

  it("keeps each Properties row's example value through a reorder while the preview renders again", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    await suite.restoreWorkbenchDocument(cleanup, path);
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        ({ app }, { path }) => {
          app.workspace.detachLeavesOfType("zotlit-template-data-explorer");
          for (const leaf of app.workspace.getLeavesOfType("markdown"))
            if (leaf.view.getState().file === path) leaf.detach();
        },
        { path },
      ),
    );

    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.openFile(app.vault.getFileByPath(path)!);
        app.workspace.setActiveLeaf(leaf, { focus: true });
        app.commands.executeCommandById("zotlit:open-template-workbench");
      },
      { path: `templates/${booksProfile.document}` },
    );
    await withWorkbenchSurfaces(
      run.vaultId,
      obRunUntil(
        run.vaultId,
        async ({ page }, { path, key, tabLabel }) => {
          const view = page.workbench({ path });
          if (!view) return false;
          if (view.getState().itemIndexedKey !== key)
            await view.setState(
              { ...view.getState(), itemIndexedKey: key },
              { history: false },
            );
          const tab = Array.from(
            view.contentEl.querySelectorAll<HTMLElement>("[role=tab]"),
          ).find((tab) => tab.textContent.trim() === tabLabel);
          if (!tab) return false;
          if (tab.getAttribute("aria-selected") !== "true")
            page.press(tab, "Properties tab");
          return tab.getAttribute("aria-selected") === "true";
        },
        {
          path: `templates/${booksProfile.document}`,
          key: targetItem.key,
          tabLabel: run.m.workbench_tab_properties(),
        },
        { what: "the Books Profile's Properties tab with the target Item" },
      ),
    );
    const folded = await obRun(
      run.vaultId,
      async ({ page }, { path, note, properties }) => {
        const view = page.workbench({ path })!;
        const tab = (label: string) =>
          [
            ...view.contentEl.querySelectorAll<HTMLElement>('[role="tab"]'),
          ].find((el) => el.textContent.trim() === label)!;
        const heading = () =>
          page
            .previewPanel(view)
            ?.querySelector<HTMLElement>(".metadata-properties-heading");
        page.press(tab(note), "Note tab");
        await page.until(
          "Note preview properties",
          () => heading()?.getAttribute("aria-expanded") === "true",
        );
        page.press(heading(), "Fold preview properties");
        await page.until(
          "preview properties fold",
          () => heading()?.getAttribute("aria-expanded") === "false",
        );
        page.press(tab(properties), "Properties tab");
        await page.until(
          "Properties tab expands preview properties",
          () => heading()?.getAttribute("aria-expanded") === "true",
        );
        page.press(heading(), "Fold preview properties again");
        return await page.until(
          "manual fold on Properties tab",
          () => heading()?.getAttribute("aria-expanded") === "false",
        );
      },
      {
        path: `templates/${booksProfile.document}`,
        note: run.m.workbench_tab_note(),
        properties: run.m.workbench_tab_properties(),
      },
    );
    expect(folded).toBe(true);
    const rowsShown = () =>
      obRunUntil(
        run.vaultId,
        ({ page }, { path }) => {
          const view = page.workbench({ path })!;
          const rendered = view.registry.get(view.workbench.scheduler.state);
          return !rendered.busy &&
            rendered.staleReason === null &&
            rendered.result
            ? [...rendered.result.properties]
                .sort((a, b) => a.position - b.position)
                .map(({ key, value, missing }) =>
                  JSON.stringify({ key, value, missing }),
                )
            : null;
        },
        { path: `templates/${booksProfile.document}` },
        {
          what: "the Properties render result",
          ready: (rows) => rows !== null && rows.length >= 2,
        },
      );
    const before = (await rowsShown())!;

    const seen = await obRun(
      run.vaultId,
      async ({ page }, { path, handleLabel }) => {
        const view = page.workbench({ path })!;
        const el = view.contentEl;
        const list = Array.from(
          el.querySelectorAll<HTMLElement>('[data-part="rows"]'),
        ).find((list) => list.checkVisibility())!;
        const handle = Array.from(
          list.querySelectorAll<HTMLElement>('[data-part="handle"]'),
        ).find((handle) => handle.getAttribute("aria-label") === handleLabel);
        if (!handle) throw new Error("No drag handle on the first row");
        const revision = view.registry.get(view.workbench.scheduler.state)
          .result?.sourceRevision;
        const draftKeys = () => {
          const source = view.controller.source;
          const start = source.indexOf("\nfrontmatter:\n");
          if (start < 0) return null;
          return source
            .slice(
              start + "\nfrontmatter:\n".length,
              source.indexOf("\n---", 4),
            )
            .split(/\n(?= {2}- )/)
            .map(
              (entry) =>
                entry
                  .split("\n")
                  .map((line) => line.trim().replace(/^- /, ""))
                  .find((line) => line.startsWith("key: "))
                  ?.slice("key: ".length)
                  .trim() ?? null,
            );
        };
        const read = () => {
          const keys = draftKeys();
          const properties =
            view.registry.get(view.workbench.scheduler.state).result
              ?.properties ?? [];
          const rows = Array.from(
            list.querySelectorAll<HTMLElement>('[data-part="row"]'),
          );
          const shown = rows.map((row, index) => {
            const property = properties.find(
              ({ key, position }) =>
                position === index + 1 && key === keys?.[index],
            );
            if (typeof property?.value !== "string" || property.missing)
              return null;
            return (
              row
                .querySelector('[data-part="summary"]')
                ?.getAttribute("aria-label") === property.value
            );
          });
          return JSON.stringify({
            aligned:
              keys !== null &&
              properties.every(
                ({ key, position }) =>
                  keys[position - 1] === null || keys[position - 1] === key,
              ),
            own: shown.filter((value) => value === true).length,
            other: shown.filter((value) => value === false).length,
            rules: list.querySelectorAll('[data-part="row-toggle"] code')
              .length,
            status:
              el.querySelector('[data-part="actions"] [role="status"]') !==
              null,
          });
        };
        const first = read();
        const states: string[] = [];
        const observer = new MutationObserver(() => {
          const state = read();
          if (state !== (states.at(-1) ?? first)) states.push(state);
        });
        observer.observe(el, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        handle.focus();
        await page.trusted(handle.win).key("Down", ["alt"]);
        await page.until(
          "the Preview to render the reordered Profile",
          () => {
            const shown = view.registry.get(view.workbench.scheduler.state);
            return (
              shown.result !== null &&
              shown.result.sourceRevision !== revision &&
              shown.staleReason === null &&
              !shown.busy
            );
          },
          5000,
        );
        observer.disconnect();
        return { first, states };
      },
      {
        path: `templates/${booksProfile.document}`,
        handleLabel: run.m.workbench_drag_to_reorder(),
      },
    );

    const [title, second, ...rest] = before;
    const { own } = JSON.parse(seen.first) as { own: number };
    expect(own).toBeGreaterThan(1);
    expect(seen).toEqual({
      first: JSON.stringify({
        aligned: true,
        own,
        other: 0,
        rules: 0,
        status: false,
      }),
      states: [],
    });
    expect(await rowsShown()).toEqual([second, title, ...rest]);
  });

  it("keeps visited CodeMirror editors and their history through file tabs, Source, and a pop-out move", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    await suite.restoreWorkbenchDocument(cleanup, path);
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        app.workspace.detachLeavesOfType("zotlit-template-workbench");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
      },
      { path },
    );

    const kept = JSON.parse(
      await obRun(
        run.vaultId,
        async ({ app, page }, { path, labels }) => {
          const view = page.workbench({ path })!;
          const el = view.contentEl;
          const tab = (label: string) =>
            Array.from(el.querySelectorAll<HTMLElement>("[role=tab]")).find(
              (candidate) => candidate.textContent.trim() === label,
            ) ?? null;
          const openTab = async (label: string) => {
            const button = await page.until(`${label} tab`, () => tab(label));
            if (button.getAttribute("aria-selected") !== "true")
              page.press(button, label);
            await page.until(
              `${label} selected`,
              () => button.getAttribute("aria-selected") === "true",
            );
          };
          const editor = (selector: string) =>
            el.querySelector<CodeMirrorElement>(selector)?.cmTile?.root.view ??
            null;
          const visibleEditor = () =>
            Array.from(el.querySelectorAll<CodeMirrorElement>(".cm-content"))
              .filter((content) => content.checkVisibility())
              .map((content) => content.cmTile?.root.view)
              .find((candidate) => candidate !== undefined) ?? null;

          await page.until("the Note editor", () => visibleEditor());
          const note = visibleEditor()!;
          const sourceBefore = view.getViewData();
          note.dispatch({
            changes: {
              from: note.state.doc.length,
              insert: "\nCodeMirror retention marker",
            },
            userEvent: "input.type",
          });
          await page.until("the Note edit", () =>
            view.getViewData().includes("CodeMirror retention marker"),
          );

          await openTab(labels.annotation);
          const annotation = await page.until("the Annotation editor", () =>
            visibleEditor(),
          );
          await openTab(labels.name);
          const name = await page.until("the Name and folder editor", () =>
            editor('[data-part="filename-editor"] .cm-content'),
          );
          await openTab(labels.properties);
          const propertyRow = Array.from(
            el.querySelectorAll<HTMLElement>('[data-part="row-toggle"]'),
          ).find((row) => row.checkVisibility())!;
          page.press(propertyRow, "the first Property row");
          const property = await page.until(
            "a Property expression editor",
            () => editor('[data-part="expression"] .cm-content'),
          );
          await openTab(labels.note);

          const sourceAction = view.containerEl.querySelector<HTMLElement>(
            `.view-action[aria-label="${labels.source}"]`,
          )!;
          page.press(sourceAction, labels.source);
          const source = await page.until("the Source editor", () =>
            editor('[data-workbench-mode="source"] .cm-content'),
          );
          page.press(sourceAction, labels.source);
          await page.until(
            "the Note editor after Source",
            () => tab(labels.note)?.getAttribute("aria-selected") === "true",
          );
          await openTab(labels.name);
          const sameName =
            editor('[data-part="filename-editor"] .cm-content') === name;
          await openTab(labels.properties);
          const sameProperty =
            editor('[data-part="expression"] .cm-content') === property;
          await openTab(labels.note);

          const sameEditors = {
            note: visibleEditor() === note,
            annotation:
              editor(
                '[role="tabpanel"][data-state="annotation"] .cm-content',
              ) === annotation || el.contains(annotation.contentDOM),
            name: sameName,
            property: sameProperty,
            source:
              editor('[data-workbench-mode="source"] .cm-content') === source,
          };
          view.controller.undo();
          await page.until(
            "the Note edit undone",
            () => view.getViewData() === sourceBefore,
          );

          app.workspace.moveLeafToPopout(view.leaf);
          const movedDocument = await page.until(
            "the Workbench in a pop-out window",
            () => (view.contentEl.doc === document ? null : view.contentEl.doc),
            10000,
          );
          await page.until(
            "the editors rooted in the pop-out",
            () =>
              [note, annotation, name, property, source].every(
                (candidate) => candidate.root === movedDocument,
              ),
            10000,
          );
          return JSON.stringify({
            sameEditors,
            editorCount: el.querySelectorAll(".cm-editor").length,
            history: view.getViewData() === sourceBefore,
            moved: [note, annotation, name, property, source].every(
              (candidate) => candidate.root === movedDocument,
            ),
          });
        },
        {
          path,
          labels: {
            note: run.m.workbench_tab_note(),
            annotation: run.m.workbench_tab_annotation(),
            name: run.m.workbench_tab_name_and_folder(),
            properties: run.m.workbench_tab_properties(),
            source: run.m.workbench_advanced(),
          },
        },
      ),
    ) as {
      sameEditors: Record<string, boolean>;
      editorCount: number;
      history: boolean;
      moved: boolean;
    };
    expect(kept).toEqual({
      sameEditors: {
        note: true,
        annotation: true,
        name: true,
        property: true,
        source: true,
      },
      editorCount: 5,
      history: true,
      moved: true,
    });
  });

  it("renders the chosen Item after each choice from the item row", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        ({ app }) => {
          for (const type of [
            "zotlit-template-workbench",
            "zotlit-template-data-explorer",
          ])
            app.workspace.detachLeavesOfType(type);
        },
        undefined,
      ),
    );
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app }, { path, showPreview }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        leaf.view.containerEl
          .querySelector<HTMLElement>(
            `.view-action[aria-label="${showPreview}"]`,
          )
          ?.click();
      },
      { path, showPreview: run.m.workbench_show_preview() },
    );

    let chosen = 0;
    const choose = async (title: string) => {
      await obRunUntil(
        run.vaultId,
        ({ page }, { path, label }) => {
          const trigger = Array.from(
            page
              .itemRow(page.workbench({ path }))
              ?.querySelectorAll("button") ?? [],
          ).find((button) => button.textContent.trim() === label);
          if (!trigger) return false;
          page.press(trigger, "Choose item in the item row");
          return true;
        },
        { path, label: run.m.workbench_choose_item() },
        { what: "the item row's Choose item" },
      );
      await obRunUntil(
        run.vaultId,
        (_, { query, title }) => {
          const input =
            document.querySelector<HTMLInputElement>(".prompt input");
          if (!input) return false;
          if (input.value !== query) {
            input.value = query;
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }
          const row = Array.from(
            document.querySelectorAll<HTMLElement>(".prompt .suggestion-item"),
          ).find(
            (row) =>
              !row.closest("[aria-busy]") && row.textContent.includes(title),
          );
          return !!row;
        },
        { query: title, title },
        {
          what: `the "${title}" row in Choose item`,
        },
      );
      const folder = join(e2eResultsDir(), "screenshots");
      await mkdir(folder, { recursive: true });
      await cli([
        `vault=${run.vaultId}`,
        "dev:screenshot",
        `path=${join(folder, `workbench-choose-item-${(chosen += 1)}.png`)}`,
      ]);
      await obRun(
        run.vaultId,
        ({ page }, { title }) => {
          const row = Array.from(
            document.querySelectorAll<HTMLElement>(".prompt .suggestion-item"),
          ).find(
            (row) =>
              !row.closest("[aria-busy]") && row.textContent.includes(title),
          )!;
          row.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
          page.press(row, "search result");
        },
        { title },
      );
    };

    for (const item of [targetItem, booksProfileTargetItem, targetItem]) {
      const { groupID } = LIBRARIES.find(
        (entry) => entry.libraryID === item.libraryID,
      )!;
      const expectedKey =
        groupID === null ? item.key : `${item.key}g${groupID}`;
      await choose(item.title);
      const selected = await obRunUntil(
        run.vaultId,
        ({ page }, { path }) => {
          const view = page.workbench({ path })!;
          const result = view.registry.get(view.workbench.scheduler.state);
          if (result.busy || result.staleReason !== null || !result.result)
            return null;
          return {
            key: String(view.getState().itemIndexedKey),
            body: result.result.creationBody,
            filename: result.result.filename,
          };
        },
        { path },
        {
          what: "the chosen Item and its rendered template",
          ready: (value) =>
            value?.key === expectedKey &&
            value.body?.includes(item.title) === true,
        },
      );
      expect(selected?.key).toBe(expectedKey);
      expect(selected?.body).toContain(`Book profile: ${item.title}`);
      expect(selected?.filename).toContain(`books-${item.citationKey}`);
    }
  });

  it("opens Choose item in the pop-out window of its workbench", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        ({ app }) =>
          app.workspace.detachLeavesOfType("zotlit-template-workbench"),
        undefined,
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app }, { path }) => {
        const leaf = app.workspace.openPopoutLeaf();
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path },
          active: true,
        });
        activeWindow = window;
        activeDocument = document;
      },
      { path },
    );
    await obRunUntil(
      run.vaultId,
      ({ page }, { path, label }) => {
        const trigger = Array.from(
          page.itemRow(page.workbench({ path }))?.querySelectorAll("button") ??
            [],
        ).find((button) => button.textContent.trim() === label);
        if (!trigger || trigger.doc === document) return false;
        page.press(trigger, "Choose item in the pop-out");
        return true;
      },
      { path, label: run.m.workbench_choose_item() },
      { what: "the pop-out workbench's Choose item" },
    );
    const opened = await obRunUntil(
      run.vaultId,
      ({ page }, { path }) => {
        const own = page.workbench({ path })?.containerEl.doc;
        const doc = page
          .windowDocuments()
          .find((doc) => doc.querySelector(".prompt"));
        if (!own || !doc) return null;
        return doc === own ? "its own window" : "another window";
      },
      { path },
      {
        what: "the Choose item chooser",
        ready: (where) => where !== null,
      },
    );
    expect(opened).toBe("its own window");
  });

  it("opens the standalone explorer from the explore action, independent of an open editor", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        ({ app }) => {
          for (const type of [
            "zotlit-template-workbench",
            "zotlit-template-data-explorer",
          ])
            app.workspace.detachLeavesOfType(type);
        },
        undefined,
      ),
    );
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app }, { path, item, fields }) => {
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path, itemIndexedKey: item },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        leaf.view.containerEl
          .querySelector<HTMLElement>(`.view-action[aria-label="${fields}"]`)
          ?.click();
      },
      { path, item: targetItem.key, fields: run.m.workbench_view_fields() },
    );
    const fieldsName = (title: string) =>
      obRunUntil(
        run.vaultId,
        ({ page }, { path, title }) =>
          !!page
            .fieldsPopover(page.workbench({ path }))
            ?.innerText.includes(title),
        { path, title },
        { what: `the Fields popover to name "${title}"` },
      );
    await fieldsName(targetItem.title);

    await obRun(
      run.vaultId,
      ({ app, zotlit }, { item }) => {
        const services = zotlit.services;
        const sourceId = services.bridge.runSync(
          services.zoteroPref.current,
        ).sourceId;
        (
          app.workspace as typeof app.workspace & {
            protocolHandler: { dispatch(data: Record<string, string>): void };
          }
        ).protocolHandler.dispatch({
          action: "zotlit/explore",
          item,
          "source-id": sourceId ?? "",
        });
      },
      { item: String(booksProfileTargetItem.itemID) },
    );
    const explorer = () =>
      obRunUntil(
        run.vaultId,
        ({ page }, { title }) => {
          const leaf = page.leavesOfType("zotlit-template-data-explorer")[0];
          if (!leaf?.view.contentEl.innerText.includes(title)) return null;
          return JSON.stringify(leaf.view.getState());
        },
        { title: booksProfileTargetItem.title },
        {
          what: `the standalone explorer to show "${booksProfileTargetItem.title}"`,
          ready: (value) => value !== null,
        },
      );
    const opened = JSON.parse((await explorer())!) as Record<string, unknown>;
    expect(opened.itemIndexedKey).toEqual(
      expect.stringContaining(booksProfileTargetItem.key),
    );
    await fieldsName(targetItem.title);
    expect(
      await obRun(
        run.vaultId,
        ({ page }, { path }) =>
          page
            .workbench({ path })!
            .registry.get(page.workbench({ path })!.model.view).item?.id ??
          null,
        { path },
      ),
    ).toBe(targetItem.key);

    await obRun(
      run.vaultId,
      ({ page }, { path, item, title }) => {
        page.workbench({ path })!.setItem({ id: item, title });
      },
      { path, item: createTargetItem.key, title: createTargetItem.title },
    );
    await fieldsName(createTargetItem.title);
    expect(JSON.parse((await explorer())!)).toEqual(opened);
  });

  it("restores the Preview and its width with the workspace, and the Fields popover closed", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        ({ app }) =>
          app.workspace.detachLeavesOfType("zotlit-template-workbench"),
        undefined,
      ),
    );
    await suite.wideWindow(cleanup);
    interface Edge {
      readonly drawn: number;
      readonly container: number;
      readonly now: string | null;
      readonly max: string | null;
    }
    const read = async (state: string) => {
      await obRun(
        run.vaultId,
        async ({ app }, { path, state }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          const leaf = app.workspace.createLeafInParent(
            app.workspace.rootSplit,
            0,
          );
          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { ...(JSON.parse(state) as object), file: path },
            active: true,
          });
          type Sized = { setDimension(share: number): void };
          for (const child of (
            app.workspace.rootSplit as WorkspaceRoot & { children: unknown[] }
          ).children)
            (child as Sized).setDimension(child === leaf ? 90 : 10);
        },
        { path, state },
      );
      const read = await obRunUntil(
        run.vaultId,
        ({ page }, { path, labels }) => {
          const view = page.workbench({ path });
          if (!view) return null;
          const edges: Record<string, Edge> = {};
          for (const [side, label] of Object.entries(labels)) {
            const panel = page.previewPanel(view);
            const handle = Array.from(
              view.contentEl.querySelectorAll<HTMLElement>("[role=separator]"),
            ).find((element) => element.getAttribute("aria-label") === label);
            const container = panel?.closest<HTMLElement>(
              '[data-part="panels"]',
            );
            if (!panel || !container || !handle) return null;
            const now = handle.getAttribute("aria-valuenow");
            edges[side] = {
              drawn: panel.offsetWidth,
              container: container.clientWidth,
              now,
              max: handle.getAttribute("aria-valuemax"),
            };
          }
          return JSON.stringify({
            edges,
            saved: view.getState().panels,
            popover: page.fieldsPopover(view) !== null,
          });
        },
        {
          path,
          labels: { preview: run.m.workbench_preview_resize() },
        },
        {
          what: "the Preview restored, its edge naming its drawn width",
          ready: (value) =>
            value !== null &&
            Object.values(
              (JSON.parse(value) as { edges: Record<string, Edge> }).edges,
            ).every(({ now, drawn }) => now === String(drawn)),
        },
      );
      return JSON.parse(read!) as {
        edges: Record<"preview", Edge>;
        saved: unknown;
        popover: boolean;
      };
    };
    const panels = {
      preview: { shown: true, width: 700 },
    };
    const first = await read(
      JSON.stringify({
        panels: { ...panels, fields: { shown: true, width: 260 } },
      }),
    );
    const { preview } = first.edges;
    expect(preview.drawn).toBe(700);
    expect(preview.drawn).toBeGreaterThan(preview.container * 0.4);
    expect(preview.max).toBe(String(preview.container - 360 - 1));
    expect(first.popover).toBe(false);
    const saved = await obRun(
      run.vaultId,
      ({ page }, { path }) => {
        const view = page.workbench({ path })!;
        view.registry.set(view.workbench.fieldsPanel, "open");
        return JSON.stringify(view.getState());
      },
      { path },
    );
    const second = await read(saved);
    expect(second.edges.preview.now).toBe(String(preview.drawn));
    expect(second.popover).toBe(false);
    expect(second.saved).toEqual({
      fields: { pinned: false, hidden: false, width: 320 },
      preview: { ...panels.preview, height: 40 },
    });

    await obRunUntil(
      run.vaultId,
      ({ page }, { path }) => {
        const trigger = page
          .workbench({ path })
          ?.containerEl.querySelector<HTMLElement>(
            ".view-actions .view-action:has(svg.lucide-more-vertical)",
          );
        if (!trigger) return false;
        page.press(trigger, "More options");
        return true;
      },
      { path },
      { what: "the View's More options" },
    );
    await obRun(
      run.vaultId,
      async ({ page }, { resize, narrower }) => {
        const menu = await page.menu("the View's More options");
        (await menu.submenu(resize)).press(narrower);
      },
      {
        resize: run.m.workbench_preview_resize(),
        narrower: run.m.workbench_panel_narrower(),
      },
    );
    const narrower = preview.drawn - 64;
    const sized = JSON.parse(
      (await obRunUntil(
        run.vaultId,
        ({ page }, { path, label }) => {
          const view = page.workbench({ path });
          const handle = Array.from(
            view?.contentEl.querySelectorAll<HTMLElement>("[role=separator]") ??
              [],
          ).find((element) => element.getAttribute("aria-label") === label);
          if (!view || !handle) return null;
          return JSON.stringify({
            now: handle.getAttribute("aria-valuenow"),
            saved: (view.getState().panels as { preview: { width: number } })
              .preview.width,
          });
        },
        { path, label: run.m.workbench_preview_resize() },
        {
          what: "the Preview narrower by one menu step",
          ready: (value) =>
            value !== null &&
            (JSON.parse(value) as { now: string | null }).now ===
              String(narrower),
        },
      ))!,
    ) as {
      now: string;
      saved: number;
    };
    expect(sized.saved).toBe(narrower);
  });

  it("puts the Preview under the editor in a narrow leaf, back at the right in a wide one, and restores its height", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        ({ app }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          app.workspace.detachLeavesOfType("empty");
        },
        undefined,
      ),
    );
    await suite.wideWindow(cleanup);
    const panels = {
      fields: { pinned: false, hidden: false, width: 320 },
      preview: { shown: true, width: 400, height: 40 },
    };
    const open = (state: string, share: number | null) =>
      obRun(
        run.vaultId,
        async ({ app }, { path, state, share }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          app.workspace.detachLeavesOfType("empty");
          const leaf = app.workspace.createLeafInParent(
            app.workspace.rootSplit,
            0,
          );
          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { ...(JSON.parse(state) as object), file: path },
            active: true,
          });
          if (share === null) return;
          const other = app.workspace.createLeafBySplit(leaf, "vertical");
          await other.setViewState({ type: "empty" });
          type Sized = { setDimension(share: number): void };
          (leaf.parent as typeof leaf.parent & Sized).setDimension(share);
          (other.parent as typeof other.parent & Sized).setDimension(
            100 - share,
          );
        },
        { path, state, share },
      );
    interface Layout {
      readonly orientation: string | null;
      readonly share: string | null;
      readonly saved: unknown;
    }
    const layout = async (what: string, ready: (layout: Layout) => boolean) =>
      JSON.parse(
        (await obRunUntil(
          run.vaultId,
          ({ page }, { path, label }) => {
            const view = page.workbench({ path });
            const panel = page.previewPanel(view);
            const editor = view?.contentEl.querySelector<HTMLElement>(
              '[data-part="editor"]',
            );
            const handle = Array.from(
              view?.contentEl.querySelectorAll<HTMLElement>(
                "[role=separator]",
              ) ?? [],
            ).find((element) => element.getAttribute("aria-label") === label);
            const shared = view?.contentEl.querySelector<HTMLElement>(
              "[data-workbench-panels]",
            );
            if (!view || !panel || !editor || !handle || !shared) return null;
            return JSON.stringify({
              orientation: handle.getAttribute("aria-orientation"),
              share: handle.getAttribute("aria-valuenow"),
              saved: view.getState().panels,
            } satisfies Layout);
          },
          { path, label: run.m.workbench_preview_resize() },
          {
            what,
            ready: (value) =>
              value !== null && ready(JSON.parse(value) as Layout),
          },
        ))!,
      ) as Layout;

    await open(JSON.stringify({ panels }), 30);
    const narrow = await layout(
      "the Preview under the editor of a narrow leaf",
      (layout) => layout.orientation === "horizontal",
    );
    expect(narrow.orientation).toBe("horizontal");
    expect(narrow.share).toBe("40");

    await obRun(
      run.vaultId,
      ({ page }, { path, label }) => {
        const view = page.workbench({ path })!;
        const handle = Array.from(
          view.contentEl.querySelectorAll<HTMLElement>("[role=separator]"),
        ).find((element) => element.getAttribute("aria-label") === label)!;
        for (let press = 0; press < 2; press++)
          handle.dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
          );
      },
      { path, label: run.m.workbench_preview_resize() },
    );
    const taller = await layout(
      "the Preview at half the leaf's height",
      (layout) => layout.share === "50",
    );
    const chosen = {
      ...panels,
      preview: { ...panels.preview, height: 50 },
    };
    expect(taller.saved).toEqual(chosen);

    await obRun(
      run.vaultId,
      ({ app }) => app.workspace.detachLeavesOfType("empty"),
      undefined,
    );
    const wide = await layout(
      "the Preview at the right of a wide leaf",
      (layout) => layout.orientation === "vertical",
    );
    expect(wide.orientation).toBe("vertical");
    expect(wide.share).toBe("400");
    expect(wide.saved).toEqual(chosen);

    const saved = await obRun(
      run.vaultId,
      ({ page }, { path }) =>
        JSON.stringify(page.workbench({ path })!.getState()),
      { path },
    );
    await open(saved, 30);
    const restored = await layout(
      "the restored Preview under the editor",
      (layout) => layout.orientation === "horizontal",
    );
    expect(restored.share).toBe("50");
    expect(restored.saved).toEqual(chosen);
  });

  it("inserts a field from the Fields popover of a narrow leaf with the keyboard, and closes it on Escape, a press outside and the action", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(run.vaultId, ({ app }) =>
        app.workspace.detachLeavesOfType("empty"),
      ),
    );
    await suite.restoreWorkbenchDocument(cleanup, path);
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app }, { path, key }) => {
        app.workspace.detachLeavesOfType("zotlit-template-workbench");
        app.workspace.detachLeavesOfType("empty");
        const leaf = app.workspace.createLeafInParent(
          app.workspace.rootSplit,
          0,
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path, itemIndexedKey: key },
          active: true,
        });
        const other = app.workspace.createLeafBySplit(leaf, "vertical");
        await other.setViewState({ type: "empty" });
        type Sized = { setDimension(share: number): void };
        for (const child of (
          app.workspace.rootSplit as WorkspaceRoot & { children: unknown[] }
        ).children)
          (child as Sized).setDimension(
            child === leaf || child === leaf.parent ? 30 : 70,
          );
      },
      { path, key: targetItem.key },
    );
    const narrow = JSON.parse(
      (await obRunUntil(
        run.vaultId,
        ({ page }, { path, label }) => {
          const view = page.workbench({ path });
          const action = view?.containerEl.querySelector<HTMLElement>(
            `.view-action[aria-label="${label}"]`,
          );
          if (!view || !action || view.contentEl.clientWidth >= 600)
            return null;
          return JSON.stringify({
            popover: page.fieldsPopover(view) !== null,
            haspopup: action.getAttribute("aria-haspopup"),
            expanded: action.getAttribute("aria-expanded"),
          });
        },
        { path, label: run.m.workbench_view_fields() },
        {
          what: "a narrow leaf with its Fields action",
          ready: (value) => value !== null,
        },
      ))!,
    ) as Record<string, unknown>;
    expect(narrow).toEqual({
      popover: false,
      haspopup: "dialog",
      expanded: "false",
    });

    const walk = await obRun(
      run.vaultId,
      async ({ page }, { path, label, insert }) => {
        const { until, trusted } = page;
        const view = page.workbench({ path })!;
        const el = view.contentEl;
        const input = trusted(el.win);
        const contents = (
          el.win as Window & {
            electronWindow: { webContents: import("electron").WebContents };
          }
        ).electronWindow.webContents;
        await page.activateLeafWindow(view.leaf);
        const action = view.containerEl.querySelector<HTMLElement>(
          `.view-action[aria-label="${label}"]`,
        )!;
        const editor = await until(
          "the editor",
          () =>
            el.querySelector<CodeMirrorElement>(".cm-content")?.cmTile?.root
              .view,
        );
        await input.click(editor.contentDOM);
        editor.dispatch({ selection: { anchor: editor.state.doc.length } });
        const popover = () => page.fieldsPopover(view);
        const search = () =>
          popover()?.querySelector<HTMLInputElement>('input[type="search"]') ??
          null;
        const doiInsert = () =>
          popover()?.querySelector<HTMLElement>(
            `[data-workbench-field="DOI"] [role="button"][aria-label="${insert}"]`,
          ) ?? null;
        const tabToDoi = async () => {
          for (let step = 0; step < 12; step++) {
            if (el.doc.activeElement === doiInsert()) return true;
            await input.key("Tab");
          }
          return el.doc.activeElement === doiInsert();
        };
        await input.click(action);
        await until(
          "focus in the popover's search field",
          () => search() !== null && el.doc.activeElement === search(),
        );
        const dialog = popover()!;
        const opened = {
          expanded: action.getAttribute("aria-expanded"),
          controls: action.getAttribute("aria-controls") === dialog.id,
          modal: dialog.getAttribute("aria-modal"),
          inert: el.querySelector("[inert]") !== null,
        };
        await contents.insertText("doi");
        await until("the search finds the DOI", () => doiInsert() !== null);
        const reached = await tabToDoi();
        await input.key("Enter");
        await until(
          "the field at the cursor, the popover closed and the editor focused",
          () =>
            popover() === null &&
            editor.state.doc.toString().endsWith("{{ zt.DOI }}") &&
            editor.hasFocus,
        );
        const { head } = editor.state.selection.main;
        const inserted = {
          cursorAfter: head === editor.state.doc.length,
          expanded: action.getAttribute("aria-expanded"),
        };
        await input.click(action);
        await until(
          "the popover again",
          () => el.doc.activeElement === search(),
        );
        if (search()!.value !== "doi") {
          search()!.select();
          await contents.insertText("doi");
        }
        await until("the DOI again", () => doiInsert() !== null);
        await tabToDoi();
        const revision = view.registry.get(view.workbench.scheduler.state)
          .result?.sourceRevision;
        await input.key("Enter", ["shift"]);
        await until("the second DOI", () =>
          editor.state.doc.toString().endsWith("{{ zt.DOI }}{{ zt.DOI }}"),
        );
        const kept = popover() !== null;
        await until(
          "the Preview to render the second DOI",
          () => {
            const shown = view.registry.get(view.workbench.scheduler.state);
            return (
              shown.result !== null &&
              shown.result.sourceRevision !== revision &&
              shown.staleReason === null &&
              !shown.busy
            );
          },
          5000,
        );
        const keptFocus = el.doc.activeElement === doiInsert();
        await input.key("Escape");
        await until(
          "the search cleared by Escape",
          () => popover() !== null && search()!.value === "",
        );
        await input.key("Escape");
        await until("the popover closed by Escape", () => popover() === null);
        const escaped = el.doc.activeElement === action;
        await input.click(action);
        await until(
          "the popover for the outside press",
          () => popover() !== null,
        );
        await input.click(editor.contentDOM, { x: 8, y: 8 });
        await until(
          "the popover closed by the outside press",
          () => popover() === null,
        );
        const outside = action.getAttribute("aria-expanded");
        await input.click(action);
        await until(
          "the popover for the press on the label",
          () => popover() !== null,
        );
        await input.click(
          el.querySelector<HTMLElement>(
            "[data-workbench-item-row] > [data-part=label]",
          )!,
          { x: 4, y: 6 },
        );
        await until(
          "focus on the action after the press on the label",
          () => popover() === null && el.doc.activeElement === action,
        );
        await input.click(action);
        await until("the popover for the press", () => popover() !== null);
        await input.click(action);
        await until(
          "the popover closed by the press",
          () => popover() === null,
        );
        return JSON.stringify({
          opened,
          reached,
          inserted,
          kept,
          keptFocus,
          escaped,
          outside,
          pressed: action.getAttribute("aria-expanded"),
        });
      },
      {
        path,
        label: run.m.workbench_view_fields(),
        insert: run.m.workbench_fields_put_in_note(),
      },
    );
    expect(JSON.parse(walk)).toEqual({
      opened: {
        expanded: "true",
        controls: true,
        modal: null,
        inert: false,
      },
      reached: true,
      inserted: { cursorAfter: true, expanded: "false" },
      kept: true,
      keptFocus: true,
      escaped: true,
      outside: "false",
      pressed: "false",
    });

    await obRun(
      run.vaultId,
      ({ app }) => app.workspace.detachLeavesOfType("empty"),
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        ({ page }, { path }) => {
          const view = page.workbench({ path });
          return view ? page.fieldsPopover(view) === null : null;
        },
        { path },
        {
          what: "the widened leaf",
          ready: (value) => value !== null,
        },
      ),
    ).toBe(true);
  });

  it("shows a field's details beside the Fields popover in a wide leaf and in a bar in a narrow one, and closes them on Copy, Insert, a press outside and Escape", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(run.vaultId, ({ app }) =>
        app.workspace.detachLeavesOfType("empty"),
      ),
    );
    await suite.restoreWorkbenchDocument(cleanup, path);
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app }, { path, key }) => {
        app.workspace.detachLeavesOfType("zotlit-template-workbench");
        app.workspace.detachLeavesOfType("empty");
        const leaf = app.workspace.createLeafInParent(
          app.workspace.rootSplit,
          0,
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path, itemIndexedKey: key },
          active: true,
        });
      },
      { path, key: targetItem.key },
    );

    const walk = (wide: boolean) =>
      obRun(
        run.vaultId,
        async ({ page }, { path, label, wide }) => {
          const { until, trusted } = page;
          const view = page.workbench({ path })!;
          const el = view.contentEl;
          const win = el.win;
          const input = trusted(win);
          const contents = (
            win as Window & {
              electronWindow: { webContents: import("electron").WebContents };
            }
          ).electronWindow.webContents;
          await page.activateLeafWindow(view.leaf);
          await until(
            "the leaf at its width",
            () => el.clientWidth >= 600 === wide,
          );
          const action = view.containerEl.querySelector<HTMLElement>(
            `.view-action[aria-label="${label}"]`,
          )!;
          const content = await until("the editor", () =>
            el.querySelector<CodeMirrorElement>(".cm-content"),
          );
          const editor = content.cmTile!.root.view;
          await input.click(content);
          editor.dispatch({ selection: { anchor: editor.state.doc.length } });
          const popover = () => page.fieldsPopover(view);
          const search = () =>
            popover()?.querySelector<HTMLInputElement>(
              'input[type="search"]',
            ) ?? null;
          const row = (key: string) =>
            [
              ...(popover()?.querySelectorAll<HTMLElement>(
                "[data-workbench-field]",
              ) ?? []),
            ]
              .find((item) => item.dataset.workbenchField === key)
              ?.querySelector<HTMLElement>(":scope > [data-part=row]") ?? null;
          const details = () =>
            el.doc.querySelector<HTMLElement>("[data-part=details]");
          await input.click(action);
          await until("the Fields popover", () => search() !== null);
          const arrow = () =>
            row("authors")!.querySelector<HTMLElement>("[data-part=chevron]")!;
          const arrowStates = [arrow().getAttribute("aria-expanded")];
          for (const [open, what] of [
            [true, "the fields of the authors"],
            [false, "the authors closed again"],
          ] as const) {
            arrow().focus();
            await input.key("Return");
            await until(
              what,
              () => (row("authors[].family") !== null) === open,
            );
            arrowStates.push(arrow().getAttribute("aria-expanded"));
          }
          const title = row("title")!;
          const where = title.getBoundingClientRect();
          const hovered = new Promise((resolve) =>
            title.addEventListener("mousemove", resolve, { once: true }),
          );
          contents.sendInputEvent({
            type: "mouseMove",
            x: Math.round(where.left + 20),
            y: Math.round(where.top + where.height / 2),
          });
          await hovered;
          await until("the Title row under the pointer", () =>
            title.matches(":hover"),
          );
          await page.observeFor(
            300,
            "a hover on a row opens no details and moves no row",
          );
          const hover = {
            details: details() !== null,
          };
          await input.click(title, { x: 40, y: where.height / 2 });
          await until("the details", () => details() !== null);
          const shown = details()!;
          const opened = {
            state: shown.dataset.state,
            inPopover: popover()!.contains(shown),
            focusInSearch: el.doc.activeElement === search(),
          };
          const clipboard = window.__ztMemoryClipboard!;
          clipboard.writeText("");
          await input.click(shown.querySelector("[data-part=copy]")!);
          await until("the details closed by Copy", () => details() === null);
          const copied = {
            popover: popover() !== null,
            focusInSearch: el.doc.activeElement === search(),
            copied: await until(
              "the copied field",
              () => clipboard.readText() || null,
            ),
          };
          await input.click(title, { x: 40, y: where.height / 2 });
          await until("the details again", () => details() !== null);
          await input.click(search()!);
          await until(
            "the details closed by a press",
            () => details() === null,
          );
          await contents.insertText("ti");
          await until("the search", () => row("title") !== null);
          await input.click(row("title")!, { x: 40, y: 8 });
          await until("the details for Escape", () => details() !== null);
          await input.key("Escape");
          await until("the details closed by Escape", () => details() === null);
          const first = { query: search()!.value, popover: popover() !== null };
          await input.key("Escape");
          await until("the search cleared", () => search()!.value === "");
          const second = popover() !== null;
          await input.key("Escape");
          await until("the popover closed", () => popover() === null);
          const third = el.doc.activeElement === action;
          await input.click(content);
          editor.dispatch({ selection: { anchor: editor.state.doc.length } });
          await input.click(action);
          await until("the popover for the keys", () => search() !== null);
          await contents.insertText("doi");
          await until("the DOI", () => row("DOI") !== null);
          await input.key("Down");
          await input.key("Return");
          await until("the DOI's details", () => details() !== null);
          const keyed = el.doc.querySelector<HTMLElement>(
            "[data-workbench-field][aria-selected=true]",
          )?.dataset.workbenchField;
          await input.key("Return", [
            process.platform === "darwin" ? "meta" : "control",
          ]);
          await until(
            "the DOI inserted with the popover closed",
            () =>
              popover() === null &&
              editor.state.doc.toString().endsWith("{{ zt.DOI }}") &&
              editor.hasFocus,
          );
          const inserted = {
            editorFocus: editor.hasFocus,
          };
          await input.click(action);
          await until("the popover for Insert", () => search() !== null);
          if (search()!.value) {
            await input.key("Escape");
            await until("the search empty", () => search()!.value === "");
          }
          await input.click(row("title")!, { x: 40, y: 8 });
          await until("the details for Insert", () => details() !== null);
          await input.click(details()!.querySelector("[data-part=insert]")!);
          await until(
            "the title inserted with the popover closed",
            () =>
              popover() === null &&
              details() === null &&
              editor.state.doc.toString().endsWith("{{ zt.title }}"),
          );
          return JSON.stringify({
            arrowStates,
            hover,
            opened,
            copied,
            escape: { first, second, third },
            keyed,
            inserted,
          });
        },
        { path, label: run.m.workbench_view_fields(), wide },
      );

    const expected = (wide: boolean) => ({
      arrowStates: ["false", "true", "false"],
      hover: { details: false },
      opened: {
        state: wide ? "popover" : "bar",
        inPopover: !wide,
        focusInSearch: true,
      },
      copied: { popover: true, focusInSearch: true, copied: "{{ zt.title }}" },
      escape: {
        first: { query: "ti", popover: true },
        second: true,
        third: true,
      },
      keyed: "DOI",
      inserted: { editorFocus: true },
    });
    expect(JSON.parse(await walk(true))).toEqual(expected(true));

    await obRun(
      run.vaultId,
      async ({ app }) => {
        const leaf = app.workspace.getLeavesOfType(
          "zotlit-template-workbench",
        )[0]!;
        const other = app.workspace.createLeafBySplit(leaf, "vertical");
        await other.setViewState({ type: "empty" });
        type Sized = { setDimension(share: number): void };
        for (const child of (
          app.workspace.rootSplit as WorkspaceRoot & { children: unknown[] }
        ).children)
          (child as Sized).setDimension(
            child === leaf || child === leaf.parent ? 30 : 70,
          );
      },
      undefined,
    );
    expect(JSON.parse(await walk(false))).toEqual(expected(false));
  });

  const ALPHA_CREATORS = [
    "Ada Personal",
    "Erin Editor",
    "ZotLit Research Collective",
  ];

  it("inserts a list in the Each item form, and the Preview shows one list line per item", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    await suite.restoreWorkbenchDocument(cleanup, path);
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app }, { path, key, showPreview }) => {
        app.workspace.detachLeavesOfType("zotlit-template-workbench");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path, itemIndexedKey: key },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        leaf.view.containerEl
          .querySelector<HTMLElement>(
            `.view-action[aria-label="${showPreview}"]`,
          )
          ?.click();
      },
      {
        path,
        key: targetItem.key,
        showPreview: run.m.workbench_show_preview(),
      },
    );

    const result = await obRun(
      run.vaultId,
      async ({ page }, { path, label, eachItem, names }) => {
        const { until, trusted } = page;
        const view = page.workbench({ path })!;
        const el = view.contentEl;
        const win = el.win;
        const input = trusted(win);
        await page.activateLeafWindow(view.leaf);
        await until("the Preview", () => page.previewPanel(view) !== null);
        const action = view.containerEl.querySelector<HTMLElement>(
          `.view-action[aria-label="${label}"]`,
        )!;
        const content = el.querySelector<CodeMirrorElement>(".cm-content")!;
        const editor = content.cmTile!.root.view;
        await input.click(content);
        const end = editor.state.doc.length;
        editor.dispatch({
          changes: { from: end, insert: "\n\n" },
          selection: { anchor: end + 2 },
        });
        const popover = () => page.fieldsPopover(view);
        const row = (key: string) =>
          [
            ...(popover()?.querySelectorAll<HTMLElement>(
              "[data-workbench-field]",
            ) ?? []),
          ]
            .find((item) => item.dataset.workbenchField === key)
            ?.querySelector<HTMLElement>(":scope > [data-part=row]") ?? null;
        const details = () =>
          el.doc.querySelector<HTMLElement>("[data-part=details]");
        await input.click(action);
        await until("the creators row", () => row("creators") !== null);
        const creators = row("creators")!;
        const indexRows = [
          ...popover()!.querySelectorAll<HTMLElement>("[data-workbench-field]"),
        ].filter((item) => /\[\d+\]/.test(item.dataset.workbenchField!)).length;
        await input.click(creators, { x: 40, y: 8 });
        await until("the details", () => details() !== null);
        const radio = [
          ...details()!.querySelectorAll<HTMLInputElement>("input[type=radio]"),
        ].find((input) => input.closest("label")!.textContent === eachItem)!;
        await input.click(radio);
        await until("the Each item form", () => radio.checked);
        const snippet =
          "{% for creator in zt.creators %}\n- {{ creator }}{% endfor %}";
        await input.click(details()!.querySelector("[data-part=insert]")!);
        await until(
          "the loop inserted with the popover closed",
          () =>
            popover() === null && editor.state.doc.toString().endsWith(snippet),
        );
        const output = await until("the list to render", () => {
          const rendered = view.registry.get(view.workbench.scheduler.state);
          const body = rendered.result?.creationBody ?? "";
          return (
            !rendered.busy &&
            rendered.staleReason === null &&
            names.every((name) => body.includes(`- ${name}`)) &&
            body
          );
        });
        return {
          indexRows,
          snippet: editor.state.doc.toString().slice(-snippet.length),
          output,
        };
      },
      {
        path,
        label: run.m.workbench_view_fields(),
        eachItem: run.m.workbench_fields_details_form_loop(),
        names: ALPHA_CREATORS,
      },
    );
    expect(result.indexRows).toBe(0);
    expect(result.snippet).toBe(
      "{% for creator in zt.creators %}\n- {{ creator }}{% endfor %}",
    );
    for (const name of ALPHA_CREATORS)
      expect(result.output).toContain(`- ${name}`);
  });

  it("passes over a creator with no family name in the details' results and in the Preview", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    await suite.restoreWorkbenchDocument(cleanup, path);
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app }, { path, key, showPreview }) => {
        app.workspace.detachLeavesOfType("zotlit-template-workbench");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path, itemIndexedKey: key },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        leaf.view.containerEl
          .querySelector<HTMLElement>(
            `.view-action[aria-label="${showPreview}"]`,
          )
          ?.click();
      },
      {
        path,
        key: targetItem.key,
        showPreview: run.m.workbench_show_preview(),
      },
    );

    const result = await obRun(
      run.vaultId,
      async ({ page }, { path, label, eachItem }) => {
        const { until, trusted } = page;
        const view = page.workbench({ path })!;
        const el = view.contentEl;
        const win = el.win;
        const input = trusted(win);
        await page.activateLeafWindow(view.leaf);
        await until("the Preview", () => page.previewPanel(view) !== null);
        const action = view.containerEl.querySelector<HTMLElement>(
          `.view-action[aria-label="${label}"]`,
        )!;
        const content = el.querySelector<CodeMirrorElement>(".cm-content")!;
        const editor = content.cmTile!.root.view;
        await input.click(content);
        const end = editor.state.doc.length;
        editor.dispatch({
          changes: { from: end, insert: "\n\n" },
          selection: { anchor: end + 2 },
        });
        const popover = () => page.fieldsPopover(view);
        const row = (key: string) =>
          [
            ...(popover()?.querySelectorAll<HTMLElement>(
              "[data-workbench-field]",
            ) ?? []),
          ]
            .find((item) => item.dataset.workbenchField === key)
            ?.querySelector<HTMLElement>(":scope > [data-part=row]") ?? null;
        const details = () =>
          el.doc.querySelector<HTMLElement>("[data-part=details]");
        const openFamily = async (form?: string) => {
          for (const notice of el.doc.querySelectorAll(".notice"))
            await input.click(notice);
          await until(
            "the notices dismissed",
            () => el.doc.querySelector(".notice") === null,
          );
          await input.click(action);
          await until("the creators row", () => row("creators") !== null);
          if (row("creators[].family") === null) {
            await input.click(
              row("creators")!.querySelector<HTMLElement>(
                '[aria-label="Expand or collapse"]',
              )!,
            );
            await until(
              "the family row",
              () => row("creators[].family") !== null,
            );
          }
          await input.click(row("creators[].family")!, { x: 40, y: 8 });
          await until("the family details", () => details() !== null);
          if (!form) return;
          const radio = [
            ...details()!.querySelectorAll<HTMLInputElement>(
              "input[type=radio]",
            ),
          ].find((input) => input.closest("label")!.textContent === form)!;
          await input.click(radio);
          await until("the form", () => radio.checked);
        };
        const source = () => editor.state.doc.toString();
        const joined =
          '{{ zt.creators | map: "family" | where_exp: "value", "value != blank" | join: ", " }}';
        const loop =
          "{% for creator in zt.creators %}{% if creator.family != blank %}\n- {{ creator.family }}{% endif %}{% endfor %}";
        const render = (fragment: string) =>
          until("the template to render the inserted expression", () => {
            const state = view.registry.get(view.workbench.scheduler.state);
            const body = state.result?.creationBody ?? "";
            return (
              !state.busy &&
              state.staleReason === null &&
              body.includes(fragment) &&
              body
            );
          });
        await openFamily();
        await input.click(details()!.querySelector("[data-part=insert]")!);
        await until("the family expression inserted", () =>
          source().endsWith(joined),
        );
        await render("Personal, Editor");
        await openFamily(eachItem);
        await input.click(details()!.querySelector("[data-part=insert]")!);
        await until("the family loop inserted", () => source().endsWith(loop));
        const output = await render("- Personal");
        return {
          source: source(),
          familyNames: output
            .trimEnd()
            .split("\n")
            .filter((line) => line.trim().startsWith("- "))
            .slice(-2),
        };
      },
      {
        path,
        label: run.m.workbench_view_fields(),
        eachItem: run.m.workbench_fields_details_form_loop(),
      },
    );
    expect(result.source).toContain(
      '{{ zt.creators | map: "family" | where_exp: "value", "value != blank" | join: ", " }}',
    );
    expect(result.source).toContain(
      "{% for creator in zt.creators %}{% if creator.family != blank %}\n- {{ creator.family }}{% endif %}{% endfor %}",
    );
    expect(result.familyNames).toEqual(["- Personal", "- Editor"]);
  });

  it("pins the Fields Panel in a wide leaf, inserts while docked, hides and shows it, and restores the pin and width with the workspace", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    await suite.restoreWorkbenchDocument(cleanup, path);
    await suite.wideWindow(cleanup);
    const openLeaf = (state: string) =>
      obRun(
        run.vaultId,
        async ({ app }, { path, state }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          const leaf = app.workspace.createLeafInParent(
            app.workspace.rootSplit,
            0,
          );
          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { ...(JSON.parse(state) as object), file: path },
            active: true,
          });
          type Sized = { setDimension(share: number): void };
          for (const child of (
            app.workspace.rootSplit as WorkspaceRoot & { children: unknown[] }
          ).children)
            (child as Sized).setDimension(child === leaf ? 90 : 10);
        },
        { path, state },
      );
    await openLeaf(JSON.stringify({ itemIndexedKey: targetItem.key }));
    await obRunUntil(
      run.vaultId,
      ({ page }, { path }) => {
        const view = page.workbench({ path });
        return (
          view !== undefined &&
          view.contentEl.clientWidth >= 1000 &&
          view.contentEl.querySelector(".cm-content") !== null
        );
      },
      { path },
      { what: "a wide leaf with its editor" },
    );

    const walk = await obRun(
      run.vaultId,
      async ({ page }, { path, label, insert, resize }) => {
        const { until, trusted } = page;
        const view = page.workbench({ path })!;
        const el = view.contentEl;
        const input = trusted(el.win);
        const contents = (
          el.win as Window & {
            electronWindow: { webContents: import("electron").WebContents };
          }
        ).electronWindow.webContents;
        await page.activateLeafWindow(view.leaf);
        const action = view.containerEl.querySelector<HTMLElement>(
          `.view-action[aria-label="${label}"]`,
        )!;
        const content = el.querySelector<CodeMirrorElement>(".cm-content")!;
        const editor = content.cmTile!.root.view;
        const dock = () => page.fieldsDock(view);
        const search = (surface: HTMLElement | null) =>
          surface?.querySelector<HTMLInputElement>('input[type="search"]') ??
          null;
        const pinOf = (surface: HTMLElement | null) =>
          surface?.querySelector<HTMLElement>('[data-part="pin"]') ?? null;
        await input.click(action);
        await until(
          "the Fields popover",
          () => search(page.fieldsPopover(view)) === el.doc.activeElement,
        );
        const offered = pinOf(page.fieldsPopover(view))?.getAttribute(
          "aria-label",
        );
        await input.click(pinOf(page.fieldsPopover(view))!);
        await until(
          "the docked panel with focus in its search",
          () =>
            page.fieldsPopover(view) === null &&
            dock() !== null &&
            el.doc.activeElement === search(dock()),
        );
        const docked = dock()!;
        const pinned = {
          offered,
          label: pinOf(docked)?.getAttribute("aria-label"),
          state: pinOf(docked)?.dataset.state,
          expanded: action.getAttribute("aria-expanded"),
          inert: el.querySelector("[inert]") !== null,
        };
        await input.click(content);
        editor.dispatch({ selection: { anchor: editor.state.doc.length } });
        search(dock())!.focus();
        await contents.insertText("doi");
        const doiInsert = () =>
          dock()?.querySelector<HTMLElement>(
            `[data-workbench-field="DOI"] [role="button"][aria-label="${insert}"]`,
          ) ?? null;
        await until("the search finds the DOI", () => doiInsert() !== null);
        await input.click(doiInsert()!);
        await until(
          "the field at the cursor and the editor focused",
          () =>
            editor.state.doc.toString().endsWith("{{ zt.DOI }}") &&
            editor.hasFocus,
        );
        await contents.insertText(" ");
        const inserted = {
          docked: dock() !== null,
          typed: editor.state.doc.toString().endsWith("{{ zt.DOI }} "),
        };
        const edge = Array.from(
          el.querySelectorAll<HTMLElement>("[role=separator]"),
        ).find((handle) => handle.getAttribute("aria-label") === resize)!;
        edge.focus();
        for (let step = 0; step < 2; step++)
          edge.dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
          );
        await until(
          "the wider docked panel",
          () => edge.getAttribute("aria-valuenow") === "352",
        );
        const width = (view.getState().panels as { fields: { width: number } })
          .fields.width;
        await input.click(action);
        await until("the hidden panel", () => dock() === null);
        const hidden = {
          expanded: action.getAttribute("aria-expanded"),
          popover: page.fieldsPopover(view) !== null,
          saved: view.getState().panels,
        };
        await input.click(action);
        await until(
          "the panel shown again with focus in its search",
          () => dock() !== null && el.doc.activeElement === search(dock()),
        );
        return JSON.stringify({
          pinned,
          inserted,
          width,
          hidden,
          shown: action.getAttribute("aria-expanded"),
          state: JSON.stringify(view.getState()),
        });
      },
      {
        path,
        label: run.m.workbench_view_fields(),
        insert: run.m.workbench_fields_put_in_note(),
        resize: run.m.workbench_fields_resize(),
      },
    );
    const result = JSON.parse(walk) as {
      width: number;
      state: string;
    } & Record<string, unknown>;
    expect(result).toMatchObject({
      pinned: {
        offered: run.m.workbench_fields_pin(),
        label: run.m.workbench_fields_unpin(),
        state: "pinned",
        expanded: "true",
        inert: false,
      },
      inserted: { docked: true, typed: true },
      width: 352,
      hidden: {
        expanded: "false",
        popover: false,
        saved: { fields: { pinned: true, hidden: true, width: 352 } },
      },
      shown: "true",
    });
    await openLeaf(result.state);
    const restored = await obRunUntil(
      run.vaultId,
      ({ page }, { path, resize }) => {
        const view = page.workbench({ path });
        const dock = page.fieldsDock(view);
        const edge = Array.from(
          view?.contentEl.querySelectorAll<HTMLElement>("[role=separator]") ??
            [],
        ).find((handle) => handle.getAttribute("aria-label") === resize);
        if (!view || !dock || !edge) return null;
        return JSON.stringify({
          now: edge.getAttribute("aria-valuenow"),
          saved: view.getState().panels,
        });
      },
      { path, resize: run.m.workbench_fields_resize() },
      {
        what: "the docked Fields Panel restored with its width",
        ready: (value) => value !== null,
      },
    );
    expect(JSON.parse(restored!)).toMatchObject({
      now: "352",
      saved: { fields: { pinned: true, hidden: false, width: 352 } },
    });
  });

  it("shows a field's details beside the docked Fields Panel with the focus in them, inserts with Mod+Enter and stays docked, and stops Escape after the search", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    await suite.restoreWorkbenchDocument(cleanup, path);
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app }, { path, key }) => {
        app.workspace.detachLeavesOfType("zotlit-template-workbench");
        const leaf = app.workspace.createLeafInParent(
          app.workspace.rootSplit,
          0,
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path, itemIndexedKey: key },
          active: true,
        });
        type Sized = { setDimension(share: number): void };
        for (const child of (
          app.workspace.rootSplit as WorkspaceRoot & { children: unknown[] }
        ).children)
          (child as Sized).setDimension(child === leaf ? 90 : 10);
      },
      { path, key: targetItem.key },
    );
    await obRunUntil(
      run.vaultId,
      ({ page }, { path }) => {
        const view = page.workbench({ path });
        return (
          view !== undefined &&
          view.contentEl.clientWidth >= 1000 &&
          view.contentEl.querySelector(".cm-content") !== null
        );
      },
      { path },
      { what: "a wide leaf with its editor" },
    );

    const walk = await obRun(
      run.vaultId,
      async ({ app, page }, { path, label }) => {
        const { until, trusted } = page;
        const view = page.workbench({ path })!;
        const el = view.contentEl;
        const input = trusted(el.win);
        const contents = (
          el.win as Window & {
            electronWindow: { webContents: import("electron").WebContents };
          }
        ).electronWindow.webContents;
        await page.activateLeafWindow(view.leaf);
        const action = view.containerEl.querySelector<HTMLElement>(
          `.view-action[aria-label="${label}"]`,
        )!;
        const content = el.querySelector<CodeMirrorElement>(".cm-content")!;
        const editor = content.cmTile!.root.view;
        const dock = () => page.fieldsDock(view);
        const search = () =>
          dock()?.querySelector<HTMLInputElement>('input[type="search"]') ??
          null;
        const details = () =>
          el.doc.querySelector<HTMLElement>("[data-part=details]");
        const row = (key: string) =>
          [
            ...(dock()?.querySelectorAll<HTMLElement>(
              "[data-workbench-field]",
            ) ?? []),
          ]
            .find((item) => item.dataset.workbenchField === key)
            ?.querySelector<HTMLElement>(":scope > [data-part=row]") ?? null;
        await input.click(content);
        editor.dispatch({ selection: { anchor: editor.state.doc.length } });
        await input.click(action);
        await until("the Fields popover", () => page.fieldsPopover(view));
        await input.click(
          page
            .fieldsPopover(view)!
            .querySelector<HTMLElement>('[data-part="pin"]')!,
        );
        await until(
          "the docked panel with focus in its search",
          () => dock() !== null && el.doc.activeElement === search(),
        );
        const hotkeys = app.hotkeyManager;
        const command = "app:toggle-left-sidebar";
        const saved = hotkeys.getHotkeys(command);
        hotkeys.setHotkeys(command, [{ modifiers: ["Mod"], key: "Enter" }]);
        const mod = process.platform === "darwin" ? "meta" : "control";
        const sidebar = () => app.workspace.leftSplit.collapsed;
        await input.click(content);
        await until("the editor focused", () => editor.hasFocus);
        const editorBefore = sidebar();
        await input.key("Return", [mod]);
        await until(
          "the hotkey to toggle the sidebar from the editor",
          () => sidebar() !== editorBefore,
        );
        const liveInEditor = sidebar() !== editorBefore;
        if (liveInEditor) app.commands.executeCommandById(command);
        await until("the sidebar as it was", () => sidebar() === editorBefore);
        editor.dispatch({ selection: { anchor: editor.state.doc.length } });
        await Promise.allSettled(
          el.doc
            .getAnimations()
            .filter(
              (animation) =>
                animation.effect?.getComputedTiming().endTime !== Infinity,
            )
            .map((animation) => animation.finished),
        );
        await input.click(await page.stands(search, "the search"));
        await until(
          "the search focused",
          () => el.doc.activeElement === search(),
        );
        await contents.insertText("doi");
        await until("the DOI", () => row("DOI") !== null);
        await input.key("Down");
        await input.key("Return");
        await until("the DOI's details", () => details() !== null);
        const opened = {
          state: details()!.dataset.state,
          focus: details()!.contains(el.doc.activeElement)
            ? (el.doc.activeElement as HTMLElement).dataset.part
            : "elsewhere",
        };
        await input.key("Escape");
        await until("the details closed", () => details() === null);
        const back = {
          focusInSearch: el.doc.activeElement === search(),
          selected: el.doc.querySelector<HTMLElement>(
            "[role=treeitem][aria-selected=true]",
          )?.dataset.workbenchField,
        };
        await input.key("Return");
        await until("the DOI's details again", () => details() !== null);
        const panelBefore = sidebar();
        await input.key("Return", [mod]);
        await until(
          "the DOI inserted with the details closed and the editor focused",
          () =>
            editor.state.doc.toString().endsWith("{{ zt.DOI }}") &&
            details() === null &&
            editor.hasFocus,
        );
        const inserted = {
          field: editor.state.doc.toString().endsWith("{{ zt.DOI }}"),
          docked: dock() !== null,
          details: details(),
          hotkeyRan: sidebar() !== panelBefore,
        };
        if (inserted.hotkeyRan) app.commands.executeCommandById(command);
        if (saved) hotkeys.setHotkeys(command, saved);
        else hotkeys.removeHotkeys(command);
        search()!.focus();
        await until(
          "the search focused",
          () => el.doc.activeElement === search(),
        );
        search()!.select();
        await contents.insertText("ti");
        await until("the Title row", () => row("title") !== null);
        await input.click(row("title")!, { x: 40, y: 8 });
        await until("the Title's details", () => details() !== null);
        await input.key("Escape");
        await until("the details closed", () => details() === null);
        const first = { query: search()!.value, docked: dock() !== null };
        await input.key("Escape");
        await until("the search cleared", () => search()!.value === "");
        const second = dock() !== null;
        await input.key("Escape");
        await page.observeFor(
          200,
          "a third Escape with an empty search keeps the dock open and the focus in the search",
        );
        const third = {
          docked: dock() !== null,
          focusInSearch: el.doc.activeElement === search(),
        };
        return JSON.stringify({
          opened,
          back,
          liveInEditor,
          inserted: {
            field: inserted.field,
            docked: inserted.docked,
            details: inserted.details === null,
            hotkeyRan: inserted.hotkeyRan,
          },
          escape: { first, second, third },
        });
      },
      { path, label: run.m.workbench_view_fields() },
    );
    expect(JSON.parse(walk)).toEqual({
      opened: {
        state: "popover",
        focus: "insert",
      },
      back: { focusInSearch: true, selected: "DOI" },
      liveInEditor: true,
      inserted: { field: true, docked: true, details: true, hotkeyRan: false },
      escape: {
        first: { query: "ti", docked: true },
        second: true,
        third: { docked: true, focusInSearch: true },
      },
    });
  });

  it("refuses an insert with no place in the editor, and finds a field by its template path", async () => {
    const path = `templates/${booksProfile.document}`;
    await using cleanup = new AsyncDisposableStack();
    await suite.restoreWorkbenchDocument(cleanup, path);
    await suite.wideWindow(cleanup);
    await obRun(
      run.vaultId,
      async ({ app }, { path, key }) => {
        app.workspace.detachLeavesOfType("zotlit-template-workbench");
        const leaf = app.workspace.createLeafInParent(
          app.workspace.rootSplit,
          0,
        );
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path, itemIndexedKey: key },
          active: true,
        });
      },
      { path, key: targetItem.key },
    );
    await obRunUntil(
      run.vaultId,
      ({ page }, { path }) =>
        page.workbench({ path })?.contentEl.querySelector(".cm-content") !=
        null,
      { path },
      { what: "the workbench with its editor" },
    );

    const walk = await obRun(
      run.vaultId,
      async ({ page }, { path, label }) => {
        const { until, trusted } = page;
        const view = page.workbench({ path })!;
        const el = view.contentEl;
        const input = trusted(el.win);
        const contents = (
          el.win as Window & {
            electronWindow: { webContents: import("electron").WebContents };
          }
        ).electronWindow.webContents;
        await page.activateLeafWindow(view.leaf);
        const content = el.querySelector<CodeMirrorElement>(".cm-content")!;
        const editor = content.cmTile!.root.view;
        const source = editor.state.doc.toString();
        const popover = () => page.fieldsPopover(view);
        const search = () =>
          popover()?.querySelector<HTMLInputElement>('input[type="search"]') ??
          null;
        const details = () =>
          el.doc.querySelector<HTMLElement>("[data-part=details]");
        const keys = () =>
          [
            ...(popover()?.querySelectorAll<HTMLElement>(
              "[data-workbench-field]",
            ) ?? []),
          ]
            .filter((item) => item.checkVisibility())
            .map((item) => item.dataset.workbenchField);
        await input.click(
          view.containerEl.querySelector<HTMLElement>(
            `.view-action[aria-label="${label}"]`,
          )!,
        );
        await until("the Fields popover", () => search() !== null);
        await input.click(
          popover()!.querySelector<HTMLElement>(
            '[data-workbench-field="title"] > [data-part=row]',
          )!,
          { x: 40, y: 8 },
        );
        await until("the details", () => details() !== null);
        const insert =
          details()!.querySelector<HTMLButtonElement>("[data-part=insert]")!;
        const reason = { disabled: insert.disabled };
        await input.key("Escape");
        await until("the details closed", () => details() === null);
        await input.key("Down");
        await input.key("Return", [
          process.platform === "darwin" ? "meta" : "control",
        ]);
        const found: Record<string, unknown> = {};
        for (const query of ["zt.title", "authors.family"]) {
          search()!.select();
          await contents.insertText(query);
          await until(`the rows for ${query}`, () =>
            keys().length > 0 && search()!.value === query ? true : undefined,
          );
          found[query] = keys();
        }
        return JSON.stringify({
          reason,
          unchanged: editor.state.doc.toString() === source,
          found,
        });
      },
      {
        path,
        label: run.m.workbench_view_fields(),
      },
    );
    expect(JSON.parse(walk)).toEqual({
      reason: { disabled: true },
      unchanged: true,
      found: {
        "zt.title": ["title"],
        "authors.family": ["authors", "authors[].family"],
      },
    });
  });

  it("finds and fixes the problems of a Profile, from the Preview in a narrow and a wide leaf and from the Annotation tab", async () => {
    const path = `templates/${booksProfile.document}`;
    const partialPath = "templates/zotlit-partial.venue-line.md";
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(run.vaultId, ({ app }) =>
        app.workspace.detachLeavesOfType("empty"),
      ),
    );
    await suite.restoreWorkbenchDocument(cleanup, path);
    await suite.wideWindow(cleanup);
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { partialPath }) => {
          const partial = app.vault.getFileByPath(partialPath);
          if (partial) await app.vault.delete(partial);
        },
        { partialPath },
      ),
    );
    await obRun(
      run.vaultId,
      async ({ app, zotlit }, { partialPath }) => {
        await app.vault.create(
          partialPath,
          '---\nlanguage: liquid\n---\n{{ "x" | pandoc_cite }}\n',
        );
        await zotlit.services.bridge.runPromise(
          zotlit.services.template.refresh,
        );
      },
      { partialPath },
    );
    const call = '{% render "missing-partial" %}';
    const panels = {
      fields: { pinned: false, hidden: false, width: 320 },
      preview: { shown: true, width: 400, height: 40 },
    };
    const open = async (share: number | null) => {
      await obRun(
        run.vaultId,
        async ({ app }, { path, key, panels, share }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          app.workspace.detachLeavesOfType("empty");
          const leaf = app.workspace.createLeafInParent(
            app.workspace.rootSplit,
            0,
          );
          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { file: path, itemIndexedKey: key, panels },
            active: true,
          });
          if (share === null) return;
          const other = app.workspace.createLeafBySplit(leaf, "vertical");
          await other.setViewState({ type: "empty" });
          type Sized = { setDimension(share: number): void };
          for (const child of (
            app.workspace.rootSplit as WorkspaceRoot & { children: unknown[] }
          ).children)
            (child as Sized).setDimension(
              child === leaf || child === leaf.parent ? share : 100 - share,
            );
        },
        { path, key: annotationItem.key, panels, share },
      );
      await withWorkbenchSurfaces(
        run.vaultId,
        obRunUntil(
          run.vaultId,
          ({ page }, { path, call }) => {
            const view = page.workbench({ path });
            const editor = Array.from(
              view?.contentEl.querySelectorAll<CodeMirrorElement>(
                ".cm-content",
              ) ?? [],
            )
              .map((content) => content.cmTile?.root.view)
              .find((editor) =>
                /\{% render "(?:book-details|missing-partial)"/.test(
                  editor?.state.doc.toString() ?? "",
                ),
              );
            if (!view || !editor) return false;
            const text = editor.state.doc.toString();
            const from = text.indexOf('{% render "book-details"');
            if (from >= 0)
              editor.dispatch({
                changes: {
                  from,
                  to: text.indexOf("%}", from) + 2,
                  insert: call,
                },
                userEvent: "input.type",
              });
            editor.dispatch({ selection: { anchor: 0 } });
            return true;
          },
          { path, call },
          { what: "the note editor, with the call to a missing partial" },
        ),
      );
      await withWorkbenchSurfaces(
        run.vaultId,
        obRunUntil(
          run.vaultId,
          ({ page }, { path }) =>
            page
              .previewPanel(page.workbench({ path }))
              ?.querySelector('[data-part="problem-open"]') != null,
          { path },
          { what: "the Preview's Show problem on the missing partial" },
        ),
      );
    };
    const showProblem = async () =>
      JSON.parse(
        await obRun(
          run.vaultId,
          async ({ page }, { path, call }) => {
            const { until } = page;
            const view = page.workbench({ path })!;
            const el = view.contentEl;
            const panel = page.previewPanel(view)!;
            panel
              .querySelector<HTMLElement>('[data-part="problem-open"]')!
              .click();
            const editor = Array.from(
              el.querySelectorAll<CodeMirrorElement>(".cm-content"),
            )
              .map((content) => content.cmTile!.root.view)
              .find((editor) => editor.state.doc.toString().includes(call))!;
            const selected = () => {
              const { from, to } = editor.state.selection.main;
              return editor.state.sliceDoc(from, to);
            };
            await until(
              "the call selected in the editor",
              () => selected() === call,
            );
            return JSON.stringify({
              selected: selected(),
              problems:
                el.querySelector('[data-part="problems-open"]') !== null,
              saved: view.getState().panels,
            });
          },
          { path, call },
        ),
      ) as Record<string, unknown>;

    await open(30);
    expect(await showProblem()).toEqual({
      selected: call,
      problems: true,
      saved: panels,
    });
    await open(null);
    expect(await showProblem()).toEqual({
      selected: call,
      problems: true,
      saved: panels,
    });

    const { text: quote } = attachmentAnnotations.find(({ text }) => text)!;
    const repaired = JSON.parse(
      await obRun(
        run.vaultId,
        async ({ page }, { path, call, quote, labels }) => {
          const { until } = page;
          const view = page.workbench({ path })!;
          const el = view.contentEl;
          const pane = () =>
            el.querySelector<HTMLElement>(
              '[role="tabpanel"][data-state="active"]',
            );
          const editor = () =>
            pane()?.querySelector<CodeMirrorElement>(".cm-content")?.cmTile
              ?.root.view;
          const openTab = async (label: string) => {
            const tab = Array.from(
              el.querySelectorAll<HTMLElement>("[role=tab]"),
            ).find((button) => button.textContent.trim() === label);
            page.press(tab, label);
            await until(
              `the ${label} tab`,
              () => tab!.getAttribute("aria-selected") === "true",
            );
          };
          const edit = async (find: string, insert: string) => {
            const open = await until("the editor", editor);
            const from = open.state.doc.toString().indexOf(find);
            if (from < 0) throw new Error(`Missing in the editor: ${find}`);
            const rendered = () =>
              view.registry.get(view.workbench.scheduler.state);
            const before = rendered().result?.sourceRevision;
            open.dispatch({
              changes: { from, to: from + find.length, insert },
              userEvent: "input.type",
            });
            return until(
              `the Preview with ${insert}`,
              () => {
                const { result, busy, staleReason } = rendered();
                return (
                  !busy &&
                  staleReason === null &&
                  result?.sourceRevision !== before &&
                  result
                );
              },
              10000,
            );
          };
          const editAndDraw = async (find: string, insert: string) => {
            const { sourceRevision } = await edit(find, insert);
            await until(`the view of the Preview with ${insert}`, () =>
              page
                .previewPanel(view)!
                .querySelector(
                  `[data-zotlit-preview-result="${sourceRevision}"]`,
                ),
            );
          };
          const goToSelectedProblem = async (call: string) => {
            page.press(
              el.querySelector<HTMLElement>('[data-part="problems-open"]'),
              `the way to the selected problem, ${call}`,
            );
            await until(`${call} selected in the editor`, () => {
              const state = editor()?.state;
              if (!state) return false;
              const { from, to } = state.selection.main;
              return state.sliceDoc(from, to) === call;
            });
          };

          const failingCall = '{% render "venue-line" %}';
          await editAndDraw(call, failingCall);
          page.press(
            el.querySelector<HTMLElement>('[data-part="problems-next"]'),
            "Next problem",
          );
          await until("the problem of the failing partial", () =>
            el.querySelector('[data-part="problems-open"]'),
          );
          await editAndDraw(
            "# Book profile",
            "Read before the seminar.\n\n# Book profile",
          );
          await goToSelectedProblem(failingCall);
          const note = await edit(
            failingCall,
            "{% for annotation in zt.annotations %}{% render_annotation annotation %}{% endfor %}",
          );

          const missingCall = '{% render "absent" %}';
          await openTab(labels.annotation);
          await editAndDraw("{{ zt.text }}", missingCall);
          await openTab(labels.properties);
          const propertiesOfFailedNote = pane()!.querySelector<HTMLElement>(
            '[data-part="actions"] [data-part="empty"]',
          )?.dataset.state;
          await openTab(labels.annotation);
          page.press(
            pane()!.querySelector<HTMLElement>('[data-part="problem-open"]'),
            "Show problem of the Annotation tab",
          );
          await until("the problem of the annotation format", () =>
            el.querySelector('[data-part="problems-open"]'),
          );
          await goToSelectedProblem(missingCall);
          const annotation = await edit(missingCall, "{{ zt.text }}");
          return JSON.stringify({
            afterNoteRepair: note.diagnostics.map(({ code }) => code),
            propertiesOfFailedNote,
            afterAnnotationRepair: annotation.diagnostics.map(
              ({ code }) => code,
            ),
            noteListsAnnotations: annotation.creationBody?.includes(quote),
          });
        },
        {
          path,
          call,
          quote: quote!,
          labels: {
            annotation: run.m.workbench_tab_annotation(),
            properties: run.m.workbench_tab_properties(),
          },
        },
        { timeoutMs: 60000 },
      ),
    ) as Record<string, unknown>;
    expect(repaired).toEqual({
      afterNoteRepair: [],
      propertiesOfFailedNote: "unavailable",
      afterAnnotationRepair: [],
      noteListsAnnotations: true,
    });
  });
});
