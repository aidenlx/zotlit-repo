import { describe, expect, it } from "vitest";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";
import type { CodeMirrorElement } from "./page-notes-types.ts";

describe.skipIf(!reachable)("Extract a template partial", () => {
  registerEndToEndRunHooks();
  it.each(["liquid", "eta"] as const)(
    "moves the selected %s text into a partial in an adjacent Workbench",
    async (language) => {
      const picked =
        "---\n{{ zt.authors }}\n{{ zt.publicationTitle }}\n{{ zt.date }}";
      const title = `Extract ${language}`;
      const source = `---
id: demoextract7
name: ${title}
version: 1.0.0
contract: 2
language: ${language}
filename: paper
---
${picked}
--- zotlit:annotation ---
An annotation.`;
      const name = `extract-case-${language}`;
      const result = await obRun(
        run.vaultId,
        async (
          { app, page },
          { path, source, picked, name, labels, language },
        ) => {
          await using cleanup = new AsyncDisposableStack();
          const file = cleanup.adopt(
            await app.vault.create(path, source),
            (f) => app.vault.delete(f),
          );
          const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
            l.detach(),
          );
          const target = `templates/zotlit-partial.${name}.md`;
          cleanup.defer(async () => {
            for (const other of app.workspace.getLeavesOfType(
              "zotlit-template-workbench",
            ))
              if (
                (other.view as import("obsidian").FileView).file?.path ===
                target
              )
                other.detach();
            const partial = app.vault.getFileByPath(target);
            if (partial) await app.vault.delete(partial);
          });
          await leaf.setViewState({
            type: "zotlit-template-workbench",
            active: true,
            state: { file: file.path, tab: "note" },
          });
          await app.workspace.revealLeaf(leaf);
          const cm = await page.until(
            "the Note editor containing the selected lines",
            () =>
              [
                ...leaf.view.containerEl.querySelectorAll<CodeMirrorElement>(
                  ".cm-content",
                ),
              ]
                .map((el) => el.cmTile?.root.view)
                .find((view) => view?.state.doc.toString().includes(picked)),
          );
          const start = cm.state.doc.toString().indexOf(picked);
          const contextMenu = (head: number) => {
            cm.focus();
            cm.dispatch({ selection: { anchor: start, head } });
            return cm.contentDOM.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
              }),
            );
          };
          const menuTitles = () => [
            ...activeDocument.querySelectorAll<HTMLElement>(
              ".menu .menu-item-title",
            ),
          ];
          contextMenu(start);
          const empty = !menuTitles().some(
            (el) => el.textContent === labels.extract,
          );
          page.closePopovers(activeDocument);
          const choose = async (text: string) => {
            contextMenu(start + picked.length);
            await page.menuReady();
            const titles = menuTitles();
            const menu = titles
              .find((el) => el.textContent === text)!
              .closest<HTMLElement>(".menu")!;
            const names = [...menu.querySelectorAll(".menu-item-title")].map(
              (el) => el.textContent,
            );
            page.press(
              titles
                .find((el) => el.textContent === text)!
                .closest<HTMLElement>(".menu-item"),
              text,
            );
            return names;
          };
          const modal = () =>
            [...activeDocument.querySelectorAll<HTMLElement>(".modal")].find(
              (el) =>
                el.querySelector(".modal-title")?.textContent === labels.title,
            );
          const submit = async (text: string) => {
            const dialog = await page.until("the New partial dialog", modal);
            if (text === labels.create) {
              const input = dialog.querySelector("input")!;
              input.value = name;
              input.dispatchEvent(new Event("input", { bubbles: true }));
            }
            const btn = [...dialog.querySelectorAll("button")].find(
              (b) => b.textContent === text,
            )!;
            page.press(btn, text);
            await page.until("the New partial dialog closes", () => !modal());
          };
          const names = await choose(labels.extract);
          await submit(labels.cancel);
          const cancelled =
            cm.state.doc.sliceString(
              cm.state.selection.main.from,
              cm.state.selection.main.to,
            ) === picked && !app.vault.getFileByPath(target);
          await choose(labels.cut);
          const clipboard = (
            window as Window & { require: NodeRequire }
          ).require("electron").clipboard;
          await page.until(
            "selected lines reach the system clipboard",
            () =>
              clipboard.readText() === picked &&
              !cm.state.doc.toString().includes(picked),
          );
          const workbench = page.workbench({ path })!;
          workbench.controller.undo();
          await page.until("undo restores the cut text", () =>
            cm.state.doc.toString().includes(picked),
          );
          await choose(labels.extract);
          await submit(labels.create);
          const partial = await page.until(
            "the sibling Workbench leaf for the extracted partial",
            () => {
              const leaf2 = app.workspace
                .getLeavesOfType("zotlit-template-workbench")
                .find(
                  (l) =>
                    (l.view as import("obsidian").FileView).file?.path ===
                    target,
                );
              return leaf2 && leaf2 !== leaf
                ? (leaf2.view as import("obsidian").FileView).file
                : null;
            },
          );
          const call =
            language === "eta"
              ? `<%~ include("${name}", zt) %>`
              : `{% render "${name}" with zt as zt %}`;
          await page.until(
            "the original editor contains the partial call",
            () => cm.state.doc.toString().includes(call),
          );
          return {
            empty,
            cancelled,
            names,
            partial: await app.vault.read(partial),
          };
        },
        {
          path: `templates/${title}.md`,
          source,
          picked,
          name,
          language,
          labels: {
            cut: run.m.template_workbench_cut(),
            copy: run.m.template_workbench_copy(),
            paste: run.m.template_workbench_paste(),
            extract: run.m.template_workbench_extract_partial(),
            title: run.m.partial_new_title(),
            create: run.m.partial_new_action(),
            cancel: run.m.modal_cancel(),
          },
        },
        { timeoutMs: 30_000 },
      );
      expect(result).toMatchObject({
        empty: true,
        cancelled: true,
        names: [
          run.m.template_workbench_cut(),
          run.m.template_workbench_copy(),
          run.m.template_workbench_paste(),
          run.m.template_workbench_extract_partial(),
        ],
      });
      expect(result.partial).toBe(`---\nlanguage: ${language}\n---\n${picked}`);
    },
  );
});
