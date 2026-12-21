import { describe, expect, it } from "vitest";

import { reachable } from "./e2e-run-fixture.ts";
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { clickModalButton } from "./e2e-run-note-helpers.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";

describe.skipIf(!reachable)("Template settings", () => {
  registerEndToEndRunHooks();

  it("resets the saved Citation text document and opens its built-in replacement", async () => {
    const row = run.m.settings_citation_text_name();
    const open = run.m.settings_citation_text_open();
    const reset = run.m.settings_template_reset();
    const fixturePath = "templates/zotlit-citation.md";
    const source = await obRun(
      run.vaultId,
      ({ app }, { fixturePath }) =>
        app.vault.read(app.vault.getFileByPath(fixturePath)!),
      { fixturePath },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() =>
      obRun(
        run.vaultId,
        async ({ app }, { fixturePath, source }) => {
          app.setting.close();
          app.workspace.detachLeavesOfType("zotlit-template-workbench");
          const file = app.vault.getFileByPath(fixturePath);
          if (file) await app.vault.modify(file, source);
          else await app.vault.create(fixturePath, source);
        },
        { fixturePath, source },
      ),
    );
    await openProfilesSettings(run.vaultId, "settings_page_citations");
    await obRunUntil(
      run.vaultId,
      ({ app, page }, { row, reset, fixturePath }) => {
        const item = [
          ...app.setting.containerEl.querySelectorAll(".setting-item"),
        ].find(
          (item) =>
            item.querySelector(".setting-item-name")?.textContent === row,
        );

        const button = [...(item?.querySelectorAll("button") ?? [])].find(
          (b) => b.getAttribute("aria-label") === reset,
        );
        if (!button || !app.vault.getFileByPath(fixturePath)) return false;
        page.press(button, reset);
        return true;
      },
      { row, reset, fixturePath },
      {
        what: "Reset beside the saved Citation text document path",
      },
    );
    await clickModalButton(run.vaultId, reset, "settings");
    expect(
      await obRunUntil(
        run.vaultId,
        ({ app }, { path }) => app.vault.getFileByPath(path) === null,
        { path: fixturePath },
        { what: "the reset to remove the customized template" },
      ),
    ).toBe(true);
    await openProfilesSettings(run.vaultId, "settings_page_citations");
    await obRunUntil(
      run.vaultId,
      ({ app, page }, { row, open, reset, builtin }) => {
        const item = [
          ...app.setting.containerEl.querySelectorAll(".setting-item"),
        ].find(
          (item) =>
            item.querySelector(".setting-item-name")?.textContent === row,
        );
        const buttons = [...(item?.querySelectorAll("button") ?? [])];
        const button = buttons.find(
          (b) => b.getAttribute("aria-label") === open,
        );
        if (
          !button ||
          !item?.textContent.includes(builtin) ||
          buttons.some((b) => b.getAttribute("aria-label") === reset)
        )
          return false;
        page.press(button, open);
        return true;
      },
      { row, open, reset, builtin: run.m.settings_template_using_default() },
      { what: "Open on the built-in Citation text row" },
    );

    await obRunUntil(
      run.vaultId,
      ({ app }) =>
        app.workspace.getLeavesOfType("zotlit-template-workbench").length > 0,
      undefined,
      { what: "the Workbench to open the Citation text template" },
    );
  });
  it("keeps the active JavaScript templates button focused while turning it off", async () => {
    await openProfilesSettings(run.vaultId, "settings_page_advanced");
    const keptFocus = await obRun(
      run.vaultId,
      async ({ app, page }, { on, off, confirm }) => {
        const find = (label: string) =>
          [...app.setting.containerEl.querySelectorAll("button")].find(
            (button) => button.textContent === label,
          );
        const toggle = await page.until(
          "the JavaScript templates control",
          () => find(on) ?? find(off),
        );
        const wasEnabled = toggle.textContent === off;
        await using cleanup = new AsyncDisposableStack();
        cleanup.defer(() => app.setting.close());
        const enable = async () => {
          page.press(await page.until("Turn on", () => find(on)), on);
          const yes = await page.until("the JavaScript confirmation", () =>
            [
              ...activeDocument.querySelectorAll<HTMLButtonElement>(
                ".modal button",
              ),
            ].find((button) => button.textContent === confirm),
          );
          page.press(yes, confirm);
        };
        if (!wasEnabled) await enable();
        const button = await page.until("Turn off", () => find(off));
        button.focus();
        const focused = app.setting.containerEl.ownerDocument.activeElement;
        page.press(button, off);
        const retained = app.setting.containerEl.ownerDocument.activeElement;
        await page.until("the setting to reflect that JavaScript is off", () =>
          find(on),
        );
        if (wasEnabled) await enable();
        return focused !== null && retained === focused;
      },
      {
        on: run.m.settings_template_js_turn_on(),
        off: run.m.settings_template_js_turn_off(),
        confirm: run.m.settings_template_js_confirm_action(),
      },
      { timeoutMs: 30_000 },
    );
    expect(keptFocus).toBe(true);
  });
});
