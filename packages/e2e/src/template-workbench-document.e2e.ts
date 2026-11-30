import { describe, expect, it } from "vitest";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type { CodeMirrorElement } from "./page-notes-types.ts";
import { withWorkbenchSurfaces } from "./workbench-surfaces.ts";

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("shows each Template Document kind, returns to the source, and saves the Profile before the built-in draft", async () => {
    const profilePath = "templates/Workbench document kinds.md";
    const partialPath = "templates/zotlit-partial.workbench-document.md";
    const citationPath = "templates/zotlit-citation.md";
    const defaultPath = "templates/zotlit-profile.default.md";
    const profileSource = `---
id: workbench-document-kinds
name: Workbench document kinds
version: 1.0.0
contract: 2
language: liquid
filename: workbench-document-kinds
---
A stable note.
`;
    const partialSource = `---
language: liquid
---
{{ zt.title }}
`;
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { paths }) => {
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          for (const path of paths) {
            const file = app.vault.getFileByPath(path);
            if (file) await app.vault.delete(file);
          }
        },
        { paths: [profilePath, partialPath, defaultPath] },
      ),
    );
    await obRun(
      run.vaultId,
      async (
        { app },
        { profilePath, profileSource, partialPath, partialSource, defaultPath },
      ) => {
        await app.vault.create(profilePath, profileSource);
        await app.vault.create(partialPath, partialSource);
        await app.vault.create(defaultPath, "---\nid: [");
        const leaf = app.workspace.getLeaf("tab");
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: profilePath },
          active: true,
        });
      },
      { profilePath, profileSource, partialPath, partialSource, defaultPath },
    );
    await withWorkbenchSurfaces(
      run.vaultId,
      obRunUntil(
        run.vaultId,
        ({ page }, { profilePath }) => {
          const view = page.workbench({ path: profilePath });
          return view?.contentEl.querySelectorAll('[role="tab"]').length === 6;
        },
        { profilePath },
        { what: "the Profile's six Workbench tabs" },
      ),
    );

    const result = JSON.parse(
      await obRun(
        run.vaultId,
        async (
          { app, page, zotlit },
          {
            profilePath,
            partialPath,
            citationPath,
            defaultPath,
            labels,
            titles,
            savedName,
            targetKey,
          },
        ) => {
          type Workbench = ReturnType<typeof page.workbench> & {
            file: { path: string } | null;
            getDisplayText(): string;
            getState(): Record<string, unknown>;
            getViewData(): string;
            insertField(source: string): boolean;
            setViewData(source: string, clear: boolean): void;
            setState(
              state: unknown,
              result: { history: boolean },
            ): Promise<void>;
            registry: {
              get<T>(atom: unknown): T;
              update<T>(atom: unknown, update: (value: T) => T): void;
            };
            change: { setRoot(root: "annotation"): void };
            model: { document: unknown };
            workbench: {
              choices: unknown;
              examples: unknown;
              document: { kind: unknown; source: unknown };
              input: unknown;
            };
            templateDataTarget(): {
              indexedKey: string;
              root: string;
            } | null;
            controller: {
              readonly readOnly: boolean;
              setManifestKey(key: string, value: string): void;
            };
          };
          const leaf = app.workspace
            .getLeavesOfType("zotlit-template-workbench")
            .find(
              (candidate) => candidate.view.getState().file === profilePath,
            )!;
          const view = () => leaf.view as Workbench;
          const tabs = () =>
            Array.from(view().contentEl.querySelectorAll('[role="tab"]')).map(
              (tab) => tab.textContent,
            );
          const paneMenu = async (submenuLabel: string | null = null) => {
            const more = view().containerEl.querySelector<HTMLElement>(
              '.view-header .view-action[aria-label="More options"]',
            )!;
            page.press(more, "More options");
            const menu = await page.until("the pane menu", () =>
              Array.from(
                activeDocument.body.querySelectorAll<HTMLElement>(
                  ":scope > .menu",
                ),
              ).at(-1),
            );
            const items = Array.from(
              menu.querySelectorAll<HTMLElement>(".menu-item-title"),
              (item) => item.textContent,
            );
            let submenu: string[] | null = null;
            let submenuMenu: HTMLElement | null = null;
            if (submenuLabel) {
              const item = Array.from(
                menu.querySelectorAll<HTMLElement>(".menu-item"),
              ).find(
                (candidate) =>
                  candidate.querySelector<HTMLElement>(".menu-item-title")
                    ?.textContent === submenuLabel,
              )!;
              item.dispatchEvent(
                new MouseEvent("mouseover", { bubbles: true }),
              );
              page.press(item, submenuLabel);
              submenuMenu = await page.until("the pane submenu", () =>
                Array.from(
                  activeDocument.body.querySelectorAll<HTMLElement>(
                    ":scope > .menu",
                  ),
                ).find((candidate) => candidate !== menu),
              );
              submenu = Array.from(
                submenuMenu.querySelectorAll<HTMLElement>(".menu-item-title"),
                (candidate) => candidate.textContent,
              );
            }
            const openMenus = [menu, submenuMenu].filter(
              (candidate): candidate is HTMLElement => candidate !== null,
            );
            while (openMenus.some((candidate) => candidate.isConnected)) {
              const open = openMenus.filter(
                (candidate) => candidate.isConnected,
              ).length;
              await page.menuReady();
              activeDocument.body.dispatchEvent(
                new KeyboardEvent("keydown", {
                  key: "Escape",
                  bubbles: true,
                }),
              );
              await page.until(
                "a pane menu layer to close",
                () =>
                  openMenus.filter((candidate) => candidate.isConnected)
                    .length < open,
              );
            }
            return { items, submenu };
          };
          const profile = {
            title: view().getDisplayText(),
            tabs: tabs(),
            menu: await paneMenu(),
          };
          const editor = await page.until(
            "the Note source editor",
            () =>
              view().contentEl.querySelector<CodeMirrorElement>(".cm-content")
                ?.cmTile?.root.view,
          );
          editor.focus();
          editor.dispatch({ selection: { anchor: 0 } });
          const area = view().contentEl.querySelector<HTMLElement>(
            '[data-part="problems"]',
          )!;
          const show = await page.until("the problem's Show action", () =>
            Array.from(area.querySelectorAll<HTMLElement>("button")).find(
              (button) => button.getAttribute("aria-label") === labels.show,
            ),
          );
          show.click();
          await page.until(
            "the problem explanation",
            () => area.dataset.state === "open",
          );
          Array.from(area.querySelectorAll<HTMLElement>("button"))
            .find(
              (button) => button.getAttribute("aria-label") === labels.return,
            )!
            .click();
          const returned = await page.until("focus back in the source", () => {
            const focused =
              editor.contentDOM ===
              editor.contentDOM.ownerDocument.activeElement;
            return focused
              ? { focused, selection: editor.state.selection.main.head }
              : false;
          });

          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { file: citationPath },
            active: true,
          });
          await page.until(
            "the Citation Template tab",
            () => tabs().length === 1 && tabs()[0] === labels.citation,
          );
          const citation = {
            title: view().getDisplayText(),
            tabs: tabs(),
            menu: await paneMenu(),
            example: view()
              .contentEl.querySelector("[data-workbench-item-row]")
              ?.textContent.includes(labels.example),
            document: {
              facts: view().registry.get<{ path: string | null }>(
                view().model.document,
              ),
              kind: view().registry.get(view().workbench.document.kind),
              source: view().registry.get(view().workbench.document.source),
              hold: view().registry.get<{ hold: boolean }>(
                view().workbench.input,
              ).hold,
              edited: null as string | null,
              inserted: null as string | null,
            },
          };
          const citationSource = view().getViewData();
          const citationEditor = await page.until(
            "the Citation Template source editor",
            () =>
              view().contentEl.querySelector<CodeMirrorElement>(".cm-content")
                ?.cmTile?.root.view,
          );
          citationEditor.focus();
          citationEditor.dispatch({ selection: { anchor: 0 } });
          if (!view().insertField("{{ zt.variant }}"))
            throw new Error(
              "The Citation Template refused the field insertion",
            );
          citation.document.inserted = await page.until(
            "the inserted Citation Template field",
            () =>
              view().getViewData().includes("{{ zt.variant }}") &&
              view().getViewData(),
          );
          view().setViewData(citationSource, false);
          const editedCitation = citationSource.replace(
            "pandoc_cite",
            "pandoc_cite: 'alt'",
          );
          view().setViewData(editedCitation, false);
          citation.document.edited = await page.until(
            "the edited Citation Template source in the preview model",
            () =>
              view().registry.get(view().workbench.document.source) ===
                editedCitation && editedCitation,
          );
          view().setViewData(citationSource, false);

          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { file: partialPath },
            active: true,
          });
          await page.until(
            "the Shared Partial tab",
            () => tabs().length === 1 && tabs()[0] === labels.partial,
          );
          const partial = {
            title: view().getDisplayText(),
            tabs: tabs(),
            menu: await paneMenu(labels.partials),
          };

          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { file: profilePath },
            active: true,
          });
          await page.until(
            "the Profile tabs after the document kind changes",
            () => tabs().length === labels.profile.length,
          );
          const restored = { title: view().getDisplayText(), tabs: tabs() };
          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { file: defaultPath, tab: "match" },
            active: true,
          });
          await page.until(
            "the invalid Default Profile tabs",
            () => tabs().length === labels.profile.length,
          );
          const match = Array.from(
            view().contentEl.querySelectorAll<HTMLButtonElement>(
              '[role="tab"]',
            ),
          ).find((candidate) => candidate.textContent === labels.match)!;
          const invalidDefault = {
            matchDisabled: match.disabled,
            tab: view().getState().tab,
            settings: Array.from(
              view().contentEl.querySelectorAll("button"),
            ).some((button) => button.textContent === labels.settings),
          };

          await leaf.setViewState({
            type: "zotlit-template-workbench",
            state: { file: profilePath },
            active: true,
          });
          await page.until(
            "the Profile after the invalid Default",
            () => tabs().length === labels.profile.length,
          );
          if (
            !(await zotlit.services.bridge.runPromise(
              view().selectItem({ id: targetKey, title: null }),
            ))
          )
            throw new Error("The real Item was not selected");
          view().change.setRoot("annotation");
          type Example = {
            id: string;
            root: { indexedKey: string };
          };
          const examples = await page.until(
            "the real Item's Annotation examples",
            () => {
              const value = view().registry.get<{
                current: readonly Example[];
                example: Example | null;
              }>(view().workbench.examples);
              return value.current.length > 0 ? value : null;
            },
          );
          const chooseAnnotation = async (id: string) => {
            view().registry.update<{ annotationId: string | null }>(
              view().workbench.choices,
              (choices) => ({ ...choices, annotationId: id }),
            );
            return await page.until("the chosen Annotation example", () => {
              const chosen = view().registry.get<{ example: Example | null }>(
                view().workbench.examples,
              ).example;
              return chosen?.id === id ? chosen : null;
            });
          };
          await chooseAnnotation("example:highlight");
          const builtInExport = {
            target: view().templateDataTarget(),
            menu: await paneMenu(),
          };
          const real = await chooseAnnotation(examples.current[0]!.id);
          const realExport = {
            annotationKey: real.root.indexedKey,
            target: view().templateDataTarget(),
            menu: await paneMenu(),
          };
          view().controller.setManifestKey("name", savedName);
          const history = { history: false };
          await view().setState(
            { defaultDraft: true, tab: "match", advanced: false },
            history,
          );
          const saved = await page.until(
            "the Profile saved before the built-in draft replaces it",
            async () => {
              const file = app.vault.getFileByPath(profilePath);
              return file
                ? (await app.vault.read(file)).includes(`name: ${savedName}`)
                : false;
            },
          );
          const draft = {
            file: view().file?.path ?? null,
            readOnly: view().controller.readOnly,
            tab: view().getState().tab,
            builtIn: view().getViewData().includes("id: default"),
            history: history.history,
          };
          leaf.detach();
          await page.until(
            "the Workbench leaf to close",
            () =>
              !app.workspace
                .getLeavesOfType("zotlit-template-workbench")
                .includes(leaf),
          );
          return JSON.stringify({
            profile,
            returned,
            citation,
            partial,
            restored,
            invalidDefault,
            exports: { builtIn: builtInExport, real: realExport },
            saved,
            draft,
            titles,
          });
        },
        {
          profilePath,
          partialPath,
          citationPath,
          defaultPath,
          targetKey: "RUGIER24",
          labels: {
            show: run.m.workbench_problem_show(),
            return: run.m.workbench_problems_return(),
            citation: run.m.workbench_tab_citation(),
            partial: run.m.workbench_tab_partial(),
            partials: run.m.template_workbench_partials(),
            match: run.m.workbench_tab_match(),
            settings: run.m.workbench_open_settings(),
            example: run.m.workbench_example_title({
              name: run.m.workbench_citation_example_one_item(),
            }),
            profile: [
              run.m.workbench_tab_note(),
              run.m.workbench_tab_properties(),
              run.m.workbench_tab_annotation(),
              run.m.workbench_tab_name_and_folder(),
              run.m.workbench_tab_match(),
              run.m.workbench_tab_profile(),
            ],
          },
          titles: {
            profile: run.m.template_workbench_title_profile({
              label: "Workbench document kinds",
            }),
            citation: run.m.template_workbench_title_citation(),
            partial: run.m.template_workbench_title_partial({
              name: "workbench-document",
            }),
          },
          savedName: "Saved when closed",
        },
      ),
    );

    expect(result).toMatchObject({
      profile: { title: result.titles.profile, tabs: result.restored.tabs },
      returned: { focused: true, selection: 0 },
      citation: {
        title: result.titles.citation,
        tabs: [run.m.workbench_tab_citation()],
        example: true,
        menu: {
          items: expect.arrayContaining([
            run.m.command_customize_citation_text_name(),
            run.m.template_workbench_change_language(),
          ]),
        },
        document: {
          facts: { path: citationPath, partialName: null },
          kind: "citation",
          source: expect.stringContaining("pandoc_cite"),
          hold: false,
          inserted: expect.stringContaining("{{ zt.variant }}"),
          edited: expect.stringContaining("pandoc_cite: 'alt'"),
        },
      },
      partial: {
        title: result.titles.partial,
        tabs: [run.m.workbench_tab_partial()],
        menu: {
          items: expect.arrayContaining([
            run.m.command_customize_citation_text_name(),
            run.m.workbench_choose_annotation(),
            run.m.template_workbench_change_language(),
            run.m.template_workbench_partials(),
          ]),
          submenu: ["book-details", run.m.workbench_partial_new()],
        },
      },
      restored: { title: result.titles.profile },
      invalidDefault: {
        matchDisabled: true,
        tab: "note",
        settings: false,
      },
      exports: {
        builtIn: {
          target: { indexedKey: "RUGIER24", root: "note" },
          menu: {
            items: expect.arrayContaining([
              run.m.template_data_explorer_export_selected_paper(),
            ]),
          },
        },
        real: {
          annotationKey: expect.any(String),
          target: { root: "annotation" },
          menu: {
            items: expect.arrayContaining([
              run.m.template_data_explorer_menu_export_json(),
            ]),
          },
        },
      },
      saved: true,
      draft: {
        file: null,
        readOnly: true,
        tab: "note",
        builtIn: true,
        history: true,
      },
    });
    expect(result.profile.menu.items).toContain(
      run.m.command_customize_citation_text_name(),
    );
    expect(result.profile.menu.items).not.toContain(
      run.m.template_workbench_change_language(),
    );
    expect(result.citation.menu.items).not.toContain(
      run.m.workbench_choose_annotation(),
    );
    expect(result.exports.real.target.indexedKey).toBe(
      result.exports.real.annotationKey,
    );
  });
});
