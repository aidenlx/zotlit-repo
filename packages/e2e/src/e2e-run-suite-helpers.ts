import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { expect } from "vitest";

import type { FixtureItem } from "@zotlit/scripts/fixture";

import { booksProfile, e2eVaultPath } from "./e2e-run-fixture.ts";
import { openProfilesSettings, unreadOf } from "./e2e-run-helpers.ts";
import { run } from "./e2e-run-lifecycle.ts";
import {
  pressPromptKey,
  selectItemSuggestion,
} from "./e2e-run-note-helpers.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import { withWorkbenchSurfaces } from "./workbench-surfaces.ts";

async function wideWindow(
  cleanup: AsyncDisposableStack,
  height = 1000,
): Promise<void> {
  const size = await obRun(
    run.vaultId,
    async (_context) => {
      return (require("@electron/remote") as typeof import("@electron/remote"))
        .getCurrentWindow()
        .getContentSize();
    },
    undefined,
  );
  cleanup.defer(async () => {
    await obRun(
      run.vaultId,
      async (_context, { windowSize }) => {
        (require("@electron/remote") as typeof import("@electron/remote"))
          .getCurrentWindow()
          .setContentSize(...(windowSize as [number, number]));
      },
      { windowSize: size },
    );
  });
  await obRun(
    run.vaultId,
    async ({ app }, { height }) => {
      app.workspace.leftSplit.collapse();
      app.workspace.rightSplit.collapse();
      (require("@electron/remote") as typeof import("@electron/remote"))
        .getCurrentWindow()
        .setContentSize(1600, height);
    },
    { height },
  );
  await obRunUntil(
    run.vaultId,
    async ({ app }) => {
      return [
        activeWindow.innerWidth,
        ...[app.workspace.leftSplit, app.workspace.rightSplit].map((split) =>
          Math.round(
            (
              split as import("obsidian").WorkspaceSidedock & {
                containerEl: HTMLElement;
              }
            ).containerEl.getBoundingClientRect().width,
          ),
        ),
      ];
    },
    undefined,
    {
      ready: (value) => isDeepStrictEqual(value, [1600, 0, 0]),
      what: "the window to reach 1600 pixels wide with both sidebars collapsed",
    },
  );
}
/**
 * Obsidian starts a save when it closes a changed view and gives no promise of
 * it, so the cleanup saves before it closes the Workbench.
 */
async function restoreWorkbenchDocument(
  cleanup: AsyncDisposableStack,
  path: string,
): Promise<void> {
  const original = await readFile(join(e2eVaultPath, path), "utf-8");
  cleanup.defer(() =>
    obRun(
      run.vaultId,
      async ({ app }, { path, original }) => {
        const type = "zotlit-template-workbench";
        for (const { view } of app.workspace.getLeavesOfType(type))
          if ("save" in view)
            await (view as import("obsidian").TextFileView).save();
        app.workspace.detachLeavesOfType(type);
        await app.vault.modify(app.vault.getFileByPath(path)!, original);
      },
      { path, original },
    ),
  );
}
function libraryHeader(
  selection: string,
  items: readonly FixtureItem[],
  {
    noted,
    shown,
  }: { noted?: (item: FixtureItem) => boolean; shown?: number } = {},
): string {
  const unread = unreadOf(items, noted).length;
  const papers =
    shown === undefined
      ? run.m.library_view_heading_papers({ count: items.length })
      : run.m.library_view_heading_papers_of({
          count: shown,
          total: items.length,
        });
  return unread === 0
    ? `${selection} | ${papers}`
    : `${selection} | ${papers} · ${run.m.library_view_heading_unread({ count: unread })}`;
}
const articlesProfile = {
  id: "Ar7Kd2QpX9Mn",
  label: "Articles",
  document: "zotlit-profile.articles.md",
};
const bookMatch = { and: ['itemType == "book"', 'library == "personal"'] };

function conditionReady({
  row = 0,
  kind,
  operator,
  value,
}: {
  row?: number;
  kind: "item-type" | "library" | "collection";
  operator: string;
  value: string;
}): Promise<boolean> {
  return obRunUntil(
    run.vaultId,
    ({ page }, { row, kind, operator, value, labels }) => {
      const line = page
        .workbench()
        ?.contentEl.querySelectorAll("[data-condition-row]")[row];
      const control = (selector: string, label: string) =>
        line?.querySelector<
          HTMLButtonElement | HTMLSelectElement | HTMLInputElement
        >(`${selector}[aria-label="${CSS.escape(label)}"]`);
      return (
        page.valueOf(control("button", labels.kind)) === kind &&
        page.valueOf(control("select", labels.operator)) === operator &&
        page.valueOf(
          kind === "collection"
            ? page.labelledInput(line, labels.value)
            : control("button", labels.value),
        ) === value
      );
    },
    {
      row,
      kind,
      operator,
      value,
      labels: {
        kind: run.m.workbench_match_condition_kind(),
        operator: run.m.workbench_filter_operator(),
        value: run.m.workbench_filter_value(),
      },
    },
    { what: "condition value" },
  );
}

async function shapeCondition(
  row: number,
  kind: "item-type" | "library",
  value: string,
): Promise<void> {
  const labels = {
    kind: run.m.workbench_match_condition_kind(),
    value: run.m.workbench_filter_value(),
  };
  await obRun(
    run.vaultId,
    async ({ page }, { row, kind, labels }) => {
      const control = (label: string) => {
        const rows = page
          .workbench()!
          .contentEl.querySelectorAll("[data-condition-row]");
        return rows[row]!.querySelector<HTMLButtonElement | HTMLSelectElement>(
          `:is(select,button)[aria-label="${CSS.escape(label)}"]`,
        );
      };
      const type = control(labels.kind);
      if (page.valueOf(type) === kind) return;
      await page.pick(type, kind, "Condition type");
      await page.until(
        `the ${kind} value control`,
        () =>
          page.valueOf(control(labels.kind)) === kind &&
          page.valueOf(control(labels.value)) === "",
      );
    },
    { row, kind, labels },
  );
  await obRun(
    run.vaultId,
    async ({ page }, { row, value, labels }) => {
      const rows = page
        .workbench()!
        .contentEl.querySelectorAll("[data-condition-row]");
      await page.pick(
        rows[row]!.querySelector<HTMLButtonElement | HTMLSelectElement>(
          `:is(select,button)[aria-label="${CSS.escape(labels.value)}"]`,
        ),
        value,
        "Value",
      );
    },
    { row, value, labels },
  );
  await conditionReady({ row, kind, operator: "is", value });
}

async function addLibraryCondition(selector: string): Promise<void> {
  await obRun(
    run.vaultId,
    async ({ page }, { addConditionLabel }) => {
      const { press } = page;
      const editor = page.workbench()?.contentEl;
      press(
        Array.from(editor!.querySelectorAll("button")).find(
          (button) => button.textContent.trim() === addConditionLabel,
        ),
        "Add condition",
      );
    },
    { addConditionLabel: run.m.workbench_match_add_condition() },
  );
  await shapeCondition(1, "library", selector);
}

async function openMatchEditor(): Promise<void> {
  await openProfilesSettings(run.vaultId, "settings_page_profiles");
  await obRunUntil(
    run.vaultId,
    async ({ app, page }, { booksProfileLabel, editButtonLabel }) => {
      const { press } = page;
      const settings = app.setting.containerEl;
      const row = Array.from(settings.querySelectorAll(".setting-item")).find(
        (el) =>
          el.querySelector(".setting-item-name")?.textContent ===
          booksProfileLabel,
      );
      const button =
        row &&
        Array.from(row.querySelectorAll("button")).find(
          (button) => button.getAttribute("aria-label") === editButtonLabel,
        );
      if (!button || button.disabled) return false;
      press(button, "Edit profile");
      return true;
    },
    {
      booksProfileLabel: booksProfile.label,
      editButtonLabel: run.m.settings_profile_edit(),
    },
    {
      what: "the Edit profile button for the books profile in the settings tab",
    },
  );
  await withWorkbenchSurfaces(
    run.vaultId,
    obRunUntil(
      run.vaultId,
      async ({ page }, { tabLabel }) => {
        const { press } = page;
        const editor = page.workbench()?.contentEl;
        const tab = Array.from(
          editor?.querySelectorAll<HTMLElement>("[role=tab]") ?? [],
        ).find((tab) => tab.textContent.trim() === tabLabel);
        press(tab, "Match tab");
        return (
          !!editor?.querySelector("[data-part=fieldset]") &&
          !editor?.ownerDocument.querySelector(".modal.mod-settings")
        );
      },
      { tabLabel: run.m.workbench_tab_match() },
      { what: "the workbench fieldset to open after pressing the match tab" },
    ),
  );
}

async function mainSettings() {
  await obRun(run.vaultId, ({ page }) => page.activateMainWindow());
  await obRun(
    run.vaultId,
    async ({ app }) => {
      app.vault.setConfig("settingsPopoutWindow", false);
      app.setting.open();
      app.setting.openTabById("zotlit");
    },
    undefined,
  );
}

function clickTemplateCustomize() {
  return obRunUntil(
    run.vaultId,
    async ({ app, page }, { settingName, editButtonLabel }) => {
      const { press } = page;
      const settings = app.setting.containerEl;
      const row = Array.from(settings.querySelectorAll(".setting-item")).find(
        (el) =>
          el.querySelector(".setting-item-name")?.textContent === settingName,
      );
      const button =
        row &&
        Array.from(row.querySelectorAll("button")).find(
          (el) => el.getAttribute("aria-label") === editButtonLabel,
        );
      if (!button || button.disabled) return false;
      press(button, "Edit template");
      return true;
    },
    {
      settingName: run.m.settings_profile_document_name(),
      editButtonLabel: run.m.settings_profile_edit(),
    },
    { what: "the enabled Edit button on the setting row in the settings tab" },
  );
}

async function saveMatch(match: unknown): Promise<void> {
  await obRunUntil(
    run.vaultId,
    async ({ zotlit }, { booksProfileId, expectedMatchJson }) => {
      return (
        JSON.stringify(
          (() => {
            const match = zotlit.services.bridge
              .runSync(zotlit.services.profile.profiles)
              .find((p) => p.id === booksProfileId)?.match;
            return match && "tree" in match ? match.tree : undefined;
          })(),
        ) === expectedMatchJson
      );
    },
    {
      booksProfileId: booksProfile.id,
      expectedMatchJson: JSON.stringify(match),
    },
    { what: "the Books profile match tree to equal the expected tree" },
  );
  await openProfilesSettings(run.vaultId, "settings_page_profiles");
}

async function writeMatch(
  profile: { id: string; document: string },
  match: unknown,
) {
  const path = join(e2eVaultPath, "templates", profile.document);
  const source = await readFile(path, "utf-8");
  const headerEnd = source.indexOf("\n---\n", 4);
  const header = source
    .slice(0, headerEnd)
    .split("\n")
    .filter((line) => !line.startsWith("match:"))
    .join("\n");
  await writeFile(
    path,
    `${header}\nmatch: ${JSON.stringify(match)}${source.slice(headerEnd)}`,
  );
  await obRunUntil(
    run.vaultId,
    async ({ zotlit }, { profileId, expectedMatchJson }) => {
      return (
        JSON.stringify(
          (() => {
            const match = zotlit.services.bridge
              .runSync(zotlit.services.profile.profiles)
              .find((p) => p.id === profileId)?.match;
            return match && "tree" in match ? match.tree : undefined;
          })(),
        ) === expectedMatchJson
      );
    },
    { profileId: profile.id, expectedMatchJson: JSON.stringify(match) },
    { what: "the profile match tree to equal the expected tree" },
  );
}

async function quickSwitchCreate(
  item: { title: string; key: string },
  targetVaultId = run.vaultId,
) {
  expect(
    await obRun(
      targetVaultId,
      async ({ app, page }) => {
        if (
          app.workspace.getLeavesOfType("zotlit-template-workbench").length > 0
        ) {
          using resources = new DisposableStack();
          await new Promise<void>((resolve, reject) => {
            const ref = app.workspace.on("layout-change", () => {
              if (
                app.workspace.getLeavesOfType("zotlit-template-workbench")
                  .length === 0 &&
                app.workspace.activeLeaf &&
                app.workspace.isAttached(app.workspace.activeLeaf)
              )
                resolve();
            });
            resources.defer(() => app.workspace.offref(ref));
            const timer = setTimeout(
              () =>
                reject(
                  new Error(
                    "Workbench detachment did not complete its layout change",
                  ),
                ),
              5000,
            );
            resources.defer(() => clearTimeout(timer));
            app.workspace.detachLeavesOfType("zotlit-template-workbench");
          });
        }
        await page.activateMainWindow();
        return true;
      },
      undefined,
    ),
  ).toBe(true);
  await expect
    .poll(
      () =>
        obRun(
          targetVaultId,
          async ({ app }) => {
            return String(
              app.workspace.getLeavesOfType("zotlit-template-workbench")
                .length === 0 &&
                activeWindow === window &&
                document.hasFocus(),
            );
          },
          undefined,
        ),
      { timeout: 5000 },
    )
    .toBe("true");
  await obRunUntil(
    targetVaultId,
    async ({ app }) => {
      return !!app.commands.commands["zotlit:note-quick-switcher"];
    },
    undefined,
    { what: "the zotlit:note-quick-switcher command to be registered" },
  );
  expect(
    await obRun(
      targetVaultId,
      async ({ app }) => {
        app.commands.commands["zotlit:note-quick-switcher"]!.callback!();
        const modal = Array.from(
          activeDocument.querySelectorAll(".modal-container"),
        ).at(-1)!;
        return activeWindow.getComputedStyle(modal).opacity === "0";
      },
      undefined,
    ),
  ).toBe(true);
  await obRunUntil(
    targetVaultId,
    async (_context) => {
      const modal = Array.from(
        activeDocument.querySelectorAll(".modal-container"),
      ).at(-1)!;
      return (
        activeWindow.getComputedStyle(modal).opacity === "1" &&
        !!modal.querySelector(
          ".prompt .suggestion-item, .prompt .suggestion-empty",
        )
      );
    },
    undefined,
    { what: "the last modal to fade in with a prompt suggestion row" },
  );
  await selectItemSuggestion(targetVaultId, item.title, item.key);
  await pressPromptKey(targetVaultId, "Enter");
}

export {
  wideWindow,
  restoreWorkbenchDocument,
  libraryHeader,
  articlesProfile,
  bookMatch,
  conditionReady,
  shapeCondition,
  addLibraryCondition,
  openMatchEditor,
  mainSettings,
  clickTemplateCustomize,
  saveMatch,
  writeMatch,
  quickSwitchCreate,
};
