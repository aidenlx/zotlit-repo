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
        const button = [
          ...(page.settingRow(row)?.querySelectorAll("button") ?? []),
        ].find((b) => b.getAttribute("aria-label") === reset);
        if (!button || !app.vault.getFileByPath(fixturePath)) return false;
        page.press(button, reset);
        return true;
      },
      { row, reset, fixturePath },
      { what: "Reset beside the saved Citation text document path" },
    );
    await clickModalButton(run.vaultId, reset, "settings");
    expect(
      await obRunUntil(
        run.vaultId,
        ({ app }, { fixturePath }) =>
          app.vault.getFileByPath(fixturePath) === null,
        { fixturePath },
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
  it("keeps the active JavaScript templates button focused while turning it off, and asks before turning it on", async () => {
    const setPermission = (enabled: boolean) =>
      obRun(
        run.vaultId,
        async ({ zotlit }, { enabled }) => {
          const services = zotlit.services;
          const template = (await services.runtime.context()).mapUnsafe.get(
            "zotlit/template/Template",
          ) as import("@zotlit/plugin-kernel/effect.ts").Context.Service.Shape<
            typeof import("@zotlit/notes/obsidian/template/service.ts").Template
          >;
          const previous = services.bridge.runSync(
            template.javascriptTemplatesEnabled,
          );
          await services.bridge.runPromise(
            template.setJavascriptTemplatesEnabled(enabled),
          );
          return previous;
        },
        { enabled },
      );
    const previous = await setPermission(true);
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await setPermission(previous);
    });
    await openProfilesSettings(run.vaultId, "settings_page_advanced");
    const result = await obRun(
      run.vaultId,
      async ({ app, page, zotlit }, { name }) => {
        const services = zotlit.services;
        const template = (await services.runtime.context()).mapUnsafe.get(
          "zotlit/template/Template",
        ) as import("@zotlit/plugin-kernel/effect.ts").Context.Service.Shape<
          typeof import("@zotlit/notes/obsidian/template/service.ts").Template
        >;
        const enabled = () =>
          services.bridge.runSync(template.javascriptTemplatesEnabled);
        await using cleanup = new AsyncDisposableStack();
        cleanup.defer(() => app.setting.close());
        const button = await page.until("the JavaScript templates button", () =>
          page.settingRow(name)?.querySelector("button"),
        );
        button.focus();
        page.press(button, name);
        const retained = button.ownerDocument.activeElement === button;
        await page.until("JavaScript templates to turn off", () => !enabled());
        const turnOn = await page.until(
          "the JavaScript templates button after the change",
          () => {
            const next = page.settingRow(name)?.querySelector("button");
            return next && next !== button ? next : null;
          },
        );
        page.press(turnOn, name);
        const confirm = await page
          .until("the JavaScript confirmation", () =>
            [
              ...activeDocument.querySelectorAll<HTMLButtonElement>(
                ".modal:not(.mod-settings) button.mod-cta",
              ),
            ].at(-1),
          )
          .catch((cause: unknown) => {
            const now = page.settingRow(name)?.querySelector("button") ?? null;
            const outcome = services.bridge.runSync(template.outcome);
            const state = {
              enabled: enabled(),
              outcome: {
                state: outcome.state,
                javascriptTemplatesEnabled:
                  outcome.state === "ready"
                    ? outcome.value.javascriptTemplatesEnabled
                    : null,
              },
              turnOn: {
                connected: turnOn.isConnected,
                text: turnOn.textContent,
                className: turnOn.className,
              },
              rowButton: now
                ? {
                    sameAsTurnOn: now === turnOn,
                    sameAsFirst: now === button,
                    text: now.textContent,
                    className: now.className,
                  }
                : null,
              modals: Array.from(
                activeDocument.querySelectorAll(".modal"),
                (modal) => ({
                  className: modal.className,
                  title:
                    modal.querySelector(".modal-title")?.textContent ?? null,
                }),
              ),
              activeElement: activeDocument.activeElement
                ? {
                    tag: activeDocument.activeElement.tagName,
                    className: activeDocument.activeElement.className,
                    text: activeDocument.activeElement.textContent.slice(0, 80),
                  }
                : null,
            };
            throw new Error(
              `${cause instanceof Error ? cause.message : String(cause)}; ${JSON.stringify(state)}`,
              { cause },
            );
          });
        const offWhileAsked = !enabled();
        page.press(confirm, "Confirm JavaScript templates");
        await page.until("JavaScript templates to turn on", () => enabled());
        return { retained, offWhileAsked, enabled: enabled() };
      },
      { name: run.m.settings_template_js_enable_name() },
      { timeoutMs: 30_000 },
    );
    expect(result).toEqual({
      retained: true,
      offWhileAsked: true,
      enabled: true,
    });
  });
});
