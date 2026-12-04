import { describe, expect, it } from "vitest";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun } from "./obsidian-cli.ts";
import type { CodeMirrorElement } from "./page-notes-types.ts";

describe.skipIf(!reachable)("Workbench editor restoration", () => {
  registerEndToEndRunHooks();
  it("restores selection and scroll to a second pane while the reader types in the first", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, page }) => {
        await using cleanup = new AsyncDisposableStack();
        const path = "templates/Persisted presentation.md";
        const body = Array.from({ length: 150 }, (_, index) => `Line ${index}`);
        const source = [
          "---",
          "id: rEsT0rE987p1",
          "name: Persisted presentation",
          "version: 1.0.0",
          "contract: 2",
          "filename: paper",
          "---",
          ...body,
        ].join("\n");
        cleanup.adopt(await app.vault.create(path, source), (f) =>
          app.vault.delete(f),
        );
        const first = cleanup.adopt(app.workspace.getLeaf("tab"), (l) =>
          l.detach(),
        );
        const type = "zotlit-template-workbench";
        await first.setViewState({
          type,
          state: { file: path, advanced: true },
          active: true,
        });
        const original =
          first.view as import("@zotlit/template-workbench/desktop/view/view.tsx").TemplateWorkbenchView;
        const scroll = (el: HTMLElement) =>
          el.querySelector<HTMLElement>("[data-workbench-scroll=advanced]");
        const editor = (el: HTMLElement) =>
          scroll(el)?.querySelector<CodeMirrorElement>(".cm-content")?.cmTile
            ?.root.view;
        const cm = await page.until("original Source editor", () =>
          editor(original.contentEl),
        );
        cm.focus();
        cm.dispatch({ selection: { anchor: 25, head: 7 } });
        const scrollKey = await page.until(
          "scrollable region in the Source pane",
          () =>
            Array.from(
              original.contentEl.querySelectorAll<HTMLElement>(
                "[data-workbench-scroll]",
              ),
            ).find(
              (el) =>
                el.clientHeight > 0 &&
                el.scrollHeight - el.clientHeight > 50 &&
                !el.closest("[hidden]"),
            )?.dataset.workbenchScroll,
        );
        const region = (el: HTMLElement) =>
          el.querySelector<HTMLElement>(
            `[data-workbench-scroll="${scrollKey}"]`,
          )!;
        const scroller = region(original.contentEl);
        scroller.scrollTop = 43;
        scroller.dispatchEvent(new Event("scroll"));
        const saved = original.getState();
        const ephemeral = await page.until("original Source position", () => {
          const state = original.getEphemeralState() as {
            zotlitTemplateWorkbench: {
              scroll: Record<string, { top: number }>;
              selection: { range: { anchor?: number } } | null;
            };
          };
          return state.zotlitTemplateWorkbench.scroll[scrollKey]?.top === 43 &&
            state.zotlitTemplateWorkbench.selection?.range.anchor === 25
            ? state
            : null;
        });
        const second = cleanup.adopt(
          app.workspace.getLeaf("split", "vertical"),
          (l) => l.detach(),
        );
        const input = cleanup.adopt(original.contentEl.createEl("input"), (e) =>
          e.remove(),
        );
        input.focus();
        await second.setViewState(
          { type, state: saved, active: false },
          ephemeral,
        );
        const restored = second.view as typeof original;
        const cm2 = await page.until(
          "restored Source selection and scroll",
          () => {
            const v = editor(restored.contentEl);
            return v?.state.selection.main.anchor === 25 &&
              v.state.selection.main.head === 7 &&
              region(restored.contentEl).scrollTop === 43
              ? v
              : null;
          },
        );
        const keptFocus = input.ownerDocument.activeElement === input;
        const sameState =
          JSON.stringify(restored.getState()) === JSON.stringify(saved);
        const layout = app.workspace.requestSaveLayout;
        let writes = 0;
        app.workspace.requestSaveLayout = Object.assign(
          (...args: Parameters<typeof layout>) => {
            writes++;
            return layout.apply(app.workspace, args);
          },
          layout,
        );
        cleanup.defer(() => {
          app.workspace.requestSaveLayout = layout;
        });
        cm2.dispatch({ selection: { anchor: 5 } });
        region(restored.contentEl).dispatchEvent(new Event("scroll"));
        const stableAfterScroll =
          JSON.stringify(restored.getState()) === JSON.stringify(saved);
        const presentationWrites = writes;
        const stale = {
          ...ephemeral.zotlitTemplateWorkbench,
          selection: { slice: "advanced", range: { from: -8, to: 99999 } },
          selected: 55,
        };
        restored.setEphemeralState({ zotlitTemplateWorkbench: stale });
        await page.until(
          "clamped Source selection",
          () =>
            cm2.state.selection.main.from === 0 &&
            cm2.state.selection.main.to === source.length,
        );
        const removedProperty = restored.registry.get(restored.model.view)
          .presentation.selected;
        cm2.dispatch({ selection: { anchor: 3 } });
        restored.setEphemeralState({
          zotlitTemplateWorkbench: {
            ...stale,
            context: JSON.stringify([path, "OTHER001"]),
          },
        });
        const ignoredOther = cm2.state.selection.main.head === 3;
        return {
          keptFocus,
          sameState,
          writes: presentationWrites,
          stillEqual: stableAfterScroll,
          removedProperty,
          ignoredOther,
          ephemeralKeys: Object.keys(ephemeral),
          persistentPresentation: "presentation" in saved,
          persistentRoot: "root" in saved,
        };
      },
      undefined,
      { timeoutMs: 30000 },
    );
    expect(result).toEqual({
      removedProperty: null,
      ignoredOther: true,
      keptFocus: true,
      sameState: true,
      writes: 0,
      stillEqual: true,
      ephemeralKeys: ["zotlitTemplateWorkbench"],
      persistentPresentation: false,
      persistentRoot: false,
    });
  });
});
