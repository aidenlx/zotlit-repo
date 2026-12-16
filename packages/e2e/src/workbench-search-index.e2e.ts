import { describe, expect, it } from "vitest";

import type { SearchState } from "@zotlit/plugin-services/obsidian/item-lookup/search-state.ts";
import type { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";

import { reachable, booksProfile } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { EFFECT_MODULE_PATH } from "./effect-module.ts";
import { obRun } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Workbench item search", () => {
  registerEndToEndRunHooks();
  it("keeps the prompt open on progress and opens Search index settings from the incomplete-index action", async () => {
    const result = await obRun(
      run.vaultId,
      async ({ app, zotlit, page }, { path, labels, modulePath }) => {
        const { Effect } = require(
          modulePath,
        ) as typeof import("@zotlit/plugin-kernel/effect.ts");
        await using cleanup = new AsyncDisposableStack();
        const popout = app.vault.getConfig("settingsPopoutWindow");
        cleanup.defer(() =>
          app.vault.setConfig("settingsPopoutWindow", popout),
        );
        app.vault.setConfig("settingsPopoutWindow", false);
        const services = zotlit.services;
        const lookup = (await services.runtime.context()).mapUnsafe.get(
          "zotlit/item-lookup/ItemLookup",
        ) as ItemLookup["Service"];
        const previous = Object.getOwnPropertyDescriptor(lookup, "state")!;
        let state: SearchState = { _tag: "Building", done: 120, total: 7000 };
        Object.defineProperty(lookup, "state", {
          ...previous,
          value: Effect.sync(() => state),
        });
        cleanup.defer(() => {
          Object.defineProperty(lookup, "state", previous);
        });
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        cleanup.defer(() => app.setting.close());
        await leaf.setViewState({
          type: "zotlit-template-workbench",
          state: { file: path },
          active: true,
        });
        await app.workspace.revealLeaf(leaf);
        leaf.view.containerEl
          .querySelector<HTMLElement>(
            `.view-action[aria-label="${labels.preview}"]`,
          )
          ?.click();
        const trigger = await page.until("Choose item in the Workbench", () =>
          [
            ...(page
              .itemRow(page.workbench({ path }))
              ?.querySelectorAll("button") ?? []),
          ].find((el) => el.textContent.trim() === labels.choose),
        );
        page.press(trigger, labels.choose);
        const input = await page.until("the search prompt", () =>
          activeDocument.querySelector<HTMLInputElement>(".prompt input"),
        );
        const prompt = input.closest(".prompt")!;
        const query = (text: string) => {
          input.value = text;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        query("no-such-article-84921");
        const option = (label: string) =>
          [...prompt.querySelectorAll<HTMLElement>(".suggestion-item")].find(
            (el) =>
              el.textContent.includes(label) && !el.closest("[aria-busy]"),
          );
        await page.until("the progress result", () => option(labels.progress));
        input.focus();
        await page.trusted(input.win).key("Enter");
        const held = prompt.isConnected;
        state = { _tag: "Incomplete", problem: "disk I/O error" };
        query("no-such-article-84922");
        const incomplete = await page.until("the incomplete-index action", () =>
          option(labels.incomplete),
        );
        const offered = incomplete.textContent.includes(labels.action);
        const openBeforeEnter = app.setting.isOpen;
        input.focus();
        await page.trusted(input.win).key("Enter");
        const settingsRows = () =>
          [
            ...app.setting.containerEl.querySelectorAll<HTMLElement>(
              ".setting-item-name",
            ),
          ].filter((row) => row.textContent.trim() === labels.settings);
        await page
          .until(
            "Search index settings",
            () =>
              !prompt.isConnected &&
              settingsRows().some((row) => row.isShown()),
          )
          .catch(async (error: unknown) => {
            const search = await services.bridge.runPromise(
              previous.value as typeof lookup.state,
            );
            throw new Error(
              `${error instanceof Error ? error.message : String(error)}; ${JSON.stringify(
                {
                  promptOpen: prompt.isConnected,
                  settingsOpenBeforeEnter: openBeforeEnter,
                  settingsOpen: app.setting.isOpen,
                  tab: app.setting.activeTab?.id ?? null,
                  pages: [
                    ...app.setting.containerEl.querySelectorAll(
                      ".setting-page-title",
                    ),
                  ].map((title) => title.textContent),
                  rows: settingsRows().map((row) =>
                    row.isShown() ? "shown" : "hidden",
                  ),
                  windowFocused: activeDocument.hasFocus(),
                  focused: activeDocument.activeElement?.matches(
                    ".setting-item",
                  )
                    ? "a setting row"
                    : (activeDocument.activeElement?.tagName ?? null),
                  realSearchState: search._tag,
                },
              )}`,
              { cause: error },
            );
          });
        return { held, offered };
      },
      {
        path: `templates/${booksProfile.document}`,
        modulePath: EFFECT_MODULE_PATH,
        labels: {
          preview: run.m.workbench_show_preview(),
          choose: run.m.workbench_choose_item(),
          progress: run.m.item_search_index_building({
            done: 120,
            total: 7000,
          }),
          incomplete: run.m.item_search_index_incomplete_row(),
          action: run.m.item_search_component_open_settings(),
          settings: run.m.settings_search_index_name(),
        },
      },
      { timeoutMs: 30_000 },
    );
    expect(result).toEqual({ held: true, offered: true });
  });
});
