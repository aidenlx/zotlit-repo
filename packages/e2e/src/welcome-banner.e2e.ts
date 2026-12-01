import type { WorkspaceLeaf } from "obsidian";
import { describe, expect, it } from "vitest";

import type { LibraryView } from "@zotlit/library-view/desktop/library/view.ts";
import { arrayContaining } from "@zotlit/shared/__fixtures__/matchers";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import { reloadWindow } from "./window-reload.ts";

describe.skipIf(!reachable)("End-to-end Run", () => {
  registerEndToEndRunHooks();

  it("keeps Show steps through a reload, folds them after dismissal, and dismisses a Migration Prompt with its upgrade guidance", async () => {
    const keys = [
      "welcome.dismissed",
      "welcome.requested",
      "welcome.steps-shown",
      "note.template-conversion-pending",
      "release.migration-pending",
      "release.update-pending",
      "release.notices-enabled",
      "template.folder",
    ] as const;
    const templateFolder = "zotlit-e2e-v1-templates";
    const snapshot = await obRun(
      run.vaultId,
      async ({ app, zotlit }, { keys }) => {
        const settings = zotlit.services.bridge.runSync(
          zotlit.services.settings.current,
        );
        const literatureFolder =
          settings["note.default-profile"].bindings["note.literature-folder"];
        return {
          layout: JSON.stringify(app.workspace.getLayout()),
          literatureFolder,
          literatureFolderCreated: !app.vault.getFolderByPath(literatureFolder),
          settings: Object.fromEntries(
            keys.map((key) => [key, settings[key]]),
          ) as Pick<typeof settings, (typeof keys)[number]>,
        };
      },
      { keys },
    );
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(
        run.vaultId,
        async ({ app, zotlit }, { snapshot: saved, templateFolder }) => {
          const { settings, bridge } = zotlit.services;
          bridge.runSync(settings.update(saved.settings));
          await bridge.runPromise(settings.flush);
          const templates = app.vault.getFolderByPath(templateFolder);
          if (templates) await app.vault.delete(templates, true);
          if (saved.literatureFolderCreated) {
            const folder = app.vault.getFolderByPath(saved.literatureFolder);
            if (folder) await app.vault.delete(folder, true);
          }
          await app.workspace.changeLayout(JSON.parse(saved.layout));
        },
        { snapshot, templateFolder },
      );
    });

    await obRun(
      run.vaultId,
      async ({ app, zotlit }, { snapshot: saved, templateFolder }) => {
        for (const leaf of app.workspace.getLeavesOfType("zotlit-library"))
          leaf.detach();
        if (!app.vault.getFolderByPath(saved.literatureFolder))
          await app.vault.createFolder(saved.literatureFolder);
        const templates = app.vault.getFolderByPath(templateFolder);
        if (templates) await app.vault.delete(templates, true);
        await app.vault.createFolder(templateFolder);
        await app.vault.create(`${templateFolder}/zt-note.eta.md`, "");
        const { settings, bridge } = zotlit.services;
        bridge.runSync(
          settings.update({
            "template.folder": templateFolder,
            "welcome.dismissed": true,
            "welcome.requested": false,
            "welcome.steps-shown": false,
            "note.template-conversion-pending": false,
            "release.migration-pending": true,
            "release.update-pending": false,
            "release.notices-enabled": true,
          }),
        );
        await bridge.runPromise(settings.flush);
        app.commands.executeCommandById("zotlit:open-library-view");
      },
      { snapshot, templateFolder },
    );

    await obRunUntil(
      run.vaultId,
      async ({ app, zotlit }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]?.view;
        if (!view?.welcome) return null;
        await view.welcome.settled;
        const banner = view.contentEl.querySelector<HTMLElement>(
          "[data-welcome-banner]",
        );
        const toggle = banner?.querySelector<HTMLElement>(
          "[data-welcome-setup-done] button[aria-expanded]",
        );
        return {
          expanded: toggle?.getAttribute("aria-expanded") ?? null,
          saved: zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["welcome.steps-shown"],
        };
      },
      undefined,
      {
        ready: (value) => value?.expanded === "false" && value.saved === false,
        what: "the folded Welcome setup steps",
      },
    );

    await obRun(
      run.vaultId,
      async ({ app, page }, { label }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view;
        const toggle = view.contentEl.querySelector<HTMLElement>(
          "[data-welcome-setup-done] button[aria-expanded]",
        );
        page.press(toggle, label);
        await page.until(
          "setup steps open",
          () => toggle!.getAttribute("aria-expanded") === "true",
        );
      },
      { label: run.m.welcome_show_steps() },
    );
    await obRunUntil(
      run.vaultId,
      ({ zotlit }) =>
        zotlit.services.bridge.runSync(zotlit.services.settings.current)[
          "welcome.steps-shown"
        ],
      undefined,
      { ready: (shown) => shown === true, what: "Show steps to be saved" },
    );

    await reloadWindow(run.vaultId);
    await obRun(
      run.vaultId,
      ({ app }) => {
        app.commands.executeCommandById("zotlit:open-library-view");
      },
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.welcome) return null;
          await view.welcome.settled;
          const banner = view.contentEl.querySelector<HTMLElement>(
            "[data-welcome-banner]",
          );
          return {
            expanded:
              banner
                ?.querySelector<HTMLElement>(
                  "[data-welcome-setup-done] button[aria-expanded]",
                )
                ?.getAttribute("aria-expanded") ?? null,
            steps:
              banner?.querySelectorAll<HTMLElement>("[data-welcome-step]")
                .length ?? 0,
          };
        },
        undefined,
        {
          ready: (value) => value?.expanded === "true" && value.steps === 5,
          what: "the saved open setup steps after reload",
        },
      ),
    ).toEqual({ expanded: "true", steps: 5 });

    await obRun(
      run.vaultId,
      async ({ app, page }) => {
        const view = (
          app.workspace.getLeavesOfType("zotlit-library") as (WorkspaceLeaf & {
            view: LibraryView;
          })[]
        )[0]!.view;
        page.press(
          view.contentEl.querySelector<HTMLElement>("[data-welcome-dismiss]"),
          "Dismiss the Welcome banner",
        );
        await page.until(
          "Welcome banner dismissed",
          () => !view.contentEl.querySelector("[data-welcome-banner]"),
        );
      },
      undefined,
    );
    expect(
      await obRun(
        run.vaultId,
        ({ zotlit }) =>
          zotlit.services.bridge.runSync(zotlit.services.settings.current)[
            "release.migration-pending"
          ],
        undefined,
      ),
    ).toBe(false);
    await obRun(
      run.vaultId,
      async ({ zotlit }) => {
        const { settings, bridge } = zotlit.services;
        bridge.runSync(settings.update({ "release.migration-pending": true }));
        await bridge.runPromise(settings.flush);
      },
      undefined,
    );
    await reloadWindow(run.vaultId);
    await obRun(
      run.vaultId,
      ({ app }) => {
        app.commands.executeCommandById("zotlit:open-library-view");
      },
      undefined,
    );
    expect(
      await obRunUntil(
        run.vaultId,
        async ({ app, zotlit }, { guidance }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]?.view;
          if (!view?.welcome) return null;
          await view.welcome.settled;
          const toggle = view.contentEl.querySelector<HTMLElement>(
            "[data-welcome-setup-done] button[aria-expanded]",
          );
          const banner = view.contentEl.querySelector<HTMLElement>(
            "[data-welcome-banner]",
          );
          return {
            expanded: toggle?.getAttribute("aria-expanded") ?? null,
            saved: zotlit.services.bridge.runSync(
              zotlit.services.settings.current,
            )["welcome.steps-shown"],
            headings: [
              ...(banner?.querySelectorAll<HTMLElement>(
                '[role="heading"][aria-level="3"]',
              ) ?? []),
            ].map((heading) => heading.textContent),
            guidance: banner?.textContent.includes(guidance) ?? false,
          };
        },
        { guidance: run.m.companion_zotero_10_guidance() },
        {
          ready: (value) =>
            value?.expanded === "false" &&
            value.saved === false &&
            value.headings.includes(run.m.welcome_migration_title()) &&
            value.headings.includes(run.m.welcome_companion_title()) &&
            value.guidance,
          what: "dismissal to fold the setup steps",
        },
      ),
    ).toMatchObject({
      expanded: "false",
      saved: false,
      headings: arrayContaining([
        run.m.welcome_migration_title(),
        run.m.welcome_companion_title(),
      ]),
      guidance: true,
    });

    expect(
      await obRun(
        run.vaultId,
        async ({ app, page, zotlit }) => {
          const view = (
            app.workspace.getLeavesOfType(
              "zotlit-library",
            ) as (WorkspaceLeaf & { view: LibraryView })[]
          )[0]!.view;
          page.press(
            view.contentEl.querySelector<HTMLElement>("[data-welcome-dismiss]"),
            "Dismiss the Migration Prompt",
          );
          await page.until(
            "Migration Prompt dismissed",
            () => !view.contentEl.querySelector("[data-welcome-banner]"),
          );
          return zotlit.services.bridge.runSync(
            zotlit.services.settings.current,
          )["release.migration-pending"];
        },
        undefined,
      ),
    ).toBe(false);
  });
});
