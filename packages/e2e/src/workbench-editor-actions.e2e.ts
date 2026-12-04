import { describe, expect, it } from "vitest";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Workbench editor actions", () => {
  registerEndToEndRunHooks();

  it.each(["eta", "liquid"])(
    "highlights %s across the editor tabs and synchronizes header actions with history",
    async (engine) => {
      const result = await obRun(
        run.vaultId,
        async ({ app, page }, { engine, hooks }) => {
          await using cleanup = new AsyncDisposableStack();
          const expression =
            engine === "liquid" ? "{{ zt.title }}" : "<%= zt.title %>";
          const path = `templates/Editor actions ${engine}.md`;
          const source = [
            "---",
            "id: ed1T0rAc7i0n",
            "name: Editor actions",
            "contract: 2",
            "version: 1.0.0",
            `language: ${engine}`,
            `filename: '${expression}'`,
            "---",
            `# Heading ${expression}`,
            "> Quote",
            "- List",
            `\`${expression}\``,
            "```",
            expression,
            "```",
            "--- zotlit:annotation ---",
            `# ${expression}`,
          ].join("\n");
          cleanup.adopt(await app.vault.create(path, source), (f) =>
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
          const shown = () =>
            view.contentEl.querySelector(
              '[data-workbench-mode="source"]:not([hidden])',
            ) ??
            view.contentEl.querySelector('[role="tabpanel"]:not([hidden])');
          const tokens = (cls: string) =>
            Array.from(
              shown()?.querySelectorAll(`.${cls}`) ?? [],
              (el) => el.textContent,
            );
          const delimiters = () => tokens(hooks.templateDelimiter);
          await page.until(
            "body property tokens",
            () =>
              tokens(hooks.templateProperty).length === 3 ||
              (engine === "eta" && delimiters().length === 6),
          );
          const body = {
            marker: tokens(hooks.templateMarkdownMarker),
            list: tokens(hooks.templateMarkdownListMarker),
            properties: tokens(hooks.templateProperty),
          };
          const tabs = [];
          for (const tab of ["annotation", "name"] as const) {
            view.change.setTab(tab);
            tabs.push(
              await page.until(`editor tokens for ${tab}`, () => {
                const panel = shown();
                const parsed = delimiters();
                return panel?.id.endsWith(`panel-${tab}`) && parsed.length === 2
                  ? parsed
                  : null;
              }),
            );
          }
          const header = (label: string) =>
            view.containerEl.querySelector<HTMLElement>(
              `.view-action[aria-label="${label}"]`,
            )!;
          const undo = header("Undo"),
            redo = header("Redo"),
            advanced = header("Source");
          const disabled = () => undo.getAttribute("aria-disabled") === "true";
          const initial = disabled();
          view.controller.setManifestKey("name", "Edited");
          await page.until("Undo enabled", () => !disabled());
          undo.click();
          await page.until(
            "Redo enabled",
            () => redo.getAttribute("aria-disabled") === "false",
          );
          const undone = view.getViewData() === source;
          redo.click();
          const redone = view.getViewData().includes("name: Edited");
          advanced.click();
          await page.until(
            "advanced tokens",
            () =>
              tokens(hooks.templateFrontmatter).includes("id: ed1T0rAc7i0n") &&
              delimiters().length >= 10,
          );
          const full = {
            delimiters: delimiters(),
            markers: tokens(hooks.templateMarkdownMarker),
            pressed: advanced.getAttribute("aria-pressed"),
          };
          view.setViewData(source, true);
          await page.until("reset history", disabled);
          view.controller.setManifestKey("name", "Second");
          await page.until("replacement history", () => !disabled());
          undo.click();
          return {
            body,
            tabs,
            initial,
            undone,
            redone,
            full,
            replacement: view.getViewData() === source,
          };
        },
        { engine, hooks: themeHook },
        { timeoutMs: 30000 },
      );
      const pair = engine === "liquid" ? ["{{", "}}"] : ["<%=", "%>"];
      expect(result).toMatchObject({
        body: {
          marker: ["#", ">", "-"],
          list: ["-"],
          ...(engine === "liquid"
            ? { properties: ["title", "title", "title"] }
            : {}),
        },
        tabs: [pair, pair],
        initial: true,
        undone: true,
        redone: true,
        full: {
          delimiters: Array.from({ length: 5 }, () => pair).flat(),
          markers: ["#", ">", "-", "#"],
          pressed: "true",
        },
        replacement: true,
      });
    },
  );
  it("keeps input Undo local, routes pane Undo to the document, and saves local changes once", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }) => {
        await using cleanup = new AsyncDisposableStack();
        const path = "templates/Undo dispatch.md";
        const source = [
          "---",
          "id: uNd0RoUTe7w1",
          "name: Undo dispatch",
          "contract: 2",
          "version: 1.0.0",
          "filename: undo",
          "language: liquid",
          "---",
          "Stable body.",
        ].join("\n");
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
        const controller = view.controller;
        const pane = view.contentEl;
        const input = cleanup.adopt(pane.createEl("input"), (e) => e.remove());
        const button = cleanup.adopt(pane.createEl("button"), (e) =>
          e.remove(),
        );
        const keyboard = page.trusted(pane.win);
        controller.setManifestKey("name", "Local");
        const local = view.getViewData();
        input.focus();
        await keyboard.key("Z", [
          process.platform === "darwin" ? "meta" : "control",
        ]);
        const kept = view.getViewData() === local && controller.canUndo;
        button.focus();
        await keyboard.key("Z", [
          process.platform === "darwin" ? "meta" : "control",
        ]);
        await page.until("pane Undo", () => view.getViewData() === source);
        const save = view.requestSave;
        let requests = 0;
        view.requestSave = () => {
          requests++;
          save.call(view);
        };
        cleanup.defer(() => {
          view.requestSave = save;
        });
        controller.setManifestKey("name", "Local");
        requests = 0;
        let updates = 0;
        const unsubscribe = controller.subscribe(() => {
          updates++;
        });
        cleanup.defer(unsubscribe);
        view.setViewData(local.replace("Stable body.", "External."), false);
        const external =
          view.controller === controller && updates === 1 && requests === 0;
        controller.undo();
        const first = view.getViewData() === local && requests === 1;
        controller.undo();
        const second = view.getViewData() === source;
        requests = 0;
        const invalid = "---\nname: [unfinished";
        controller.dispatch({
          changes: {
            from: 0,
            to: controller.state.doc.length,
            insert: invalid,
          },
        });
        const invalidRequested = requests === 1 && controller.document === null;
        await view.save();
        return {
          kept,
          external,
          first,
          second,
          invalidRequested,
          written: (await app.vault.read(file)) === invalid,
        };
      },
      undefined,
      { timeoutMs: 30000 },
    );
    expect(result).toEqual({
      kept: true,
      external: true,
      first: true,
      second: true,
      invalidRequested: true,
      written: true,
    });
  });
});
