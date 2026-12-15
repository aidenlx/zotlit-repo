import { DateTime } from "effect";
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import {
  CLOUD_ORIGINS_KEY,
  ROUTE_NAMESPACE,
  SESSION_SECRET_KEY,
  TRANSACTION_NAMESPACE,
} from "@zotlit/account/obsidian/storage.ts";
import { answerCode, completeSignIn, startCloud } from "@zotlit/cloud-testing";

import { obsidianLaunch } from "./container-obsidian.ts";
import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import * as suite from "./e2e-run-suite-helpers.ts";
import { cli, obRun, obRunUntil } from "./obsidian-cli.ts";
import { e2eResultsDir } from "./results-dir.ts";

declare module "./page-helpers.ts" {
  interface PageScratch {
    accountOnlineFetch?: typeof fetch;
    accountRefusedRevocations?: number;
    accountRowFlashed?: boolean;
    accountRowObserver?: MutationObserver;
  }
}

const execFileAsync = promisify(execFile);

const RESEARCHER = {
  email: "ada@example.edu",
  name: "Ada",
  password: "a long test password",
};
const PLAN_UNTIL = DateTime.makeUnsafe("2099-06-15T12:00:00Z");
const LATER_PLAN_UNTIL = DateTime.makeUnsafe("2100-06-15T12:00:00Z");

describe.skipIf(!reachable)("Account", () => {
  registerEndToEndRunHooks();

  it("signs in from the account row of the Library View through the Sign-in dialog and the browser callback with the settings left closed, reveals the account row in the settings from the Continue in Obsidian link of the cloud, the account row and the Account action once signed in, opens the account page of the cloud and shows a plan changed on the website after Check again in that row and when the settings open again, shows in the storage row how much of the plan's storage is used, at once with a loading line of the same height before the first read ends, near and over the quota, after a failed read, in the month after the plan and with no plan, with Manage files opening the files page, shows the account again after a plugin reload, keeps the sign-in with the connection line past 5 s at a start while the account host refuses each connection and shows the account at Check again once the host answers, keeps it with the unsettled mark past 5 s when the refresh of a start left and got no answer before the host closed, and shows the account when the settings open again once the host answers, with no sign-in, signs out from the revealed row while the cloud cannot be reached, with the pending line until the next start confirms the sign-out, cancels a sign-in from the settings row and shows the Withdrawn notice for its late callback, then signs in with a code in the dialog of the Account action, which keeps the sign-in after the dialog closes, hands it back through Continue in the settings and ends with its notice and the settings left closed; with the settings in their own window, the account card follows the help card with no heading, the dialog opens there and a sign-in denied in the browser brings that window to the front with the failed notice, a later press in the vault window moves the dialog there with the same code, a denied code shows its notice, and a sign-in from the settings row brings that window to the front with the account row revealed, until the cloud ends the sign-ins of the account and Check again shows that ZotLit signed the vault out", async () => {
    const m = run.m;
    await using cloud = await startCloud();
    const researcher = await cloud.createAccount({
      ...RESEARCHER,
      planUntil: PLAN_UNTIL,
    });
    const signInKeys = () =>
      obRun(
        run.vaultId,
        () =>
          Object.keys(window.localStorage).filter((key) =>
            key.includes("zotlit-auth-"),
          ),
        undefined,
      );
    const reloadPlugin = () =>
      obRunUntil(
        run.vaultId,
        async ({ app }) => {
          await app.plugins.disablePlugin("zotlit");
          await app.plugins.enablePlugin("zotlit");
          return true;
        },
        undefined,
        {
          tries: 20,
          what: "the zotlit plugin to finish its disable and enable reload",
        },
      );
    const screenshot = async (name: string) => {
      await obRun(
        run.vaultId,
        () =>
          new Promise<void>((painted) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                painted();
              });
            });
          }),
        undefined,
      );
      const folder = join(e2eResultsDir(), "screenshots");
      await mkdir(folder, { recursive: true });
      await cli([
        `vault=${run.vaultId}`,
        "dev:screenshot",
        `path=${join(folder, `account-${name}.png`)}`,
      ]);
    };
    const signedInAs = m.settings_account_signed_in_as({
      name: RESEARCHER.name,
      email: RESEARCHER.email,
    });
    let sessionId = "";
    let codeSessionId = "";
    type Target = {
      readonly row?: string;
      readonly dialog?: true;
      readonly selector?: string;
      readonly label?: string;
    };
    const pressAt = (target: Target, what: string, opens = false) =>
      obRun(
        run.vaultId,
        async ({ app, page }, { target, what, opens }) => {
          const native = window.open;
          const opened: string[] = [];
          window.open = (url) => {
            opened.push(String(url));
            return null;
          };
          try {
            const docs = [document, app.setting.getPopoutWindow()?.document];
            const scope = target.row
              ? page.settingRow(target.row)
              : target.dialog
                ? docs
                    .map((doc) =>
                      doc?.querySelector<HTMLElement>("[data-zotlit-sign-in]"),
                    )
                    .find((el) => el != null)
                : app.workspace.getLeavesOfType("zotlit-library")[0]?.view
                    .containerEl;
            const el =
              target.label === undefined
                ? scope?.querySelector<HTMLElement>(target.selector ?? "")
                : Array.from(
                    scope?.querySelectorAll<HTMLElement>(
                      target.selector ?? "button",
                    ) ?? [],
                  ).find(
                    (candidate) =>
                      candidate.textContent === target.label ||
                      candidate.getAttribute("aria-label") === target.label,
                  );
            page.press(el, what);
            return await page.until(
              `the page of ${what} to open in the browser`,
              () => (opens ? (opened[0] ?? null) : "pressed"),
              10_000,
            );
          } finally {
            window.open = native;
          }
        },
        { target, what, opens },
      );
    const signInDialog = (ready: (state: string) => boolean, what: string) =>
      obRunUntil(
        run.vaultId,
        ({ app }) => {
          const docs = [document, app.setting.getPopoutWindow()?.document];
          const dialogs = docs.flatMap((doc) =>
            Array.from(
              doc?.querySelectorAll<HTMLElement>("[data-zotlit-sign-in]") ?? [],
            ),
          );
          const el = dialogs[0];
          if (el)
            return {
              state: el.getAttribute("data-state") ?? "",
              text: el.textContent,
              code: el.querySelector("[data-sign-in-code]")?.textContent ?? "",
              settingsWindow: el.ownerDocument !== document,
              dialogs: dialogs.length,
            };
          return {
            state: "closed",
            text: "",
            code: "",
            settingsWindow: false,
            dialogs: 0,
          };
        },
        undefined,
        { ready: ({ state }) => ready(state), what },
      );
    const closeTopWithEscape = () =>
      obRun(
        run.vaultId,
        () => {
          document.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          );
        },
        undefined,
      );
    const pressRevealing = (selector: string, what: string) =>
      obRun(
        run.vaultId,
        async ({ app, page }, { selector, what, rowName }) => {
          app.setting.close();
          app.vault.setConfig("settingsPopoutWindow", false);
          let flashed = false;
          const observer = new MutationObserver((records) => {
            for (const { target } of records)
              if (
                target instanceof HTMLElement &&
                target.classList.contains("is-flashing") &&
                target.querySelector(".setting-item-name")?.textContent ===
                  rowName
              )
                flashed = true;
          });
          observer.observe(document.body, {
            subtree: true,
            attributes: true,
            attributeFilter: ["class"],
          });
          try {
            page.press(
              app.workspace
                .getLeavesOfType("zotlit-library")[0]
                ?.view.containerEl.querySelector<HTMLElement>(selector),
              what,
            );
            await page.until(
              `${what} to reveal the account row in the settings`,
              () => (flashed ? true : null),
              10_000,
            );
            return {
              open: app.setting.isOpen,
              tab: app.setting.activeTab?.id ?? null,
              pages: app.setting.pageStack.length,
              dialog: document.querySelector("[data-zotlit-sign-in]") !== null,
            };
          } finally {
            observer.disconnect();
          }
        },
        { selector, what, rowName: m.settings_account_name() },
      );
    const accountCard = () =>
      obRun(
        run.vaultId,
        ({ app, page }, { rowName }) => {
          const card = page.settingRow(rowName)?.closest(".setting-group");
          const names = (group: Element | null | undefined) =>
            Array.from(
              group?.querySelectorAll(".setting-item-name") ?? [],
              (name) => name.textContent,
            );
          return {
            top: (app.setting.activeTab?.settingItems ?? [])
              .slice(0, 3)
              .map((item) => item.id),
            heading: card?.querySelector(".setting-item-heading") != null,
            before: names(card?.previousElementSibling),
            after: names(card?.nextElementSibling)[0] ?? null,
          };
        },
        { rowName: m.settings_account_name() },
      );
    const noticeShows = (notice: string, what: string) =>
      obRunUntil(
        run.vaultId,
        (_context, { notice }) =>
          Array.from(
            document.querySelectorAll(".notice"),
            (node) => node.textContent,
          ).includes(notice),
        { notice },
        { ready: (shown) => shown, what },
      );
    const libraryRowShows = (label: string, what: string) =>
      obRunUntil(
        run.vaultId,
        ({ app }) =>
          app.workspace
            .getLeavesOfType("zotlit-library")[0]
            ?.view.containerEl.querySelector("[data-library-account]")
            ?.textContent ?? "",
        undefined,
        { ready: (text) => text === label, what },
      );
    const openLibraryView = (closeSettings = true) =>
      obRun(
        run.vaultId,
        async ({ app, page }, { closeSettings }) => {
          const { until } = page;
          if (closeSettings) app.setting.close();
          for (const notice of document.querySelectorAll<HTMLElement>(
            ".notice",
          ))
            notice.click();
          await until("the notices to close", () =>
            document.querySelector(".notice") === null ? true : null,
          );
          app.commands.executeCommandById("zotlit:open-library-view");
          const leaf = await until(
            "the Library View",
            () => app.workspace.getLeavesOfType("zotlit-library")[0],
          );
          await app.workspace.revealLeaf(leaf);
          const el = leaf.view.containerEl;
          const pane = await until("the Library Tree pane", () =>
            el.querySelector<HTMLElement>("[data-library-tree]"),
          );
          if (getComputedStyle(pane).display === "none")
            page.press(
              el.querySelector<HTMLElement>("[data-library-tree-toggle]"),
              "Library Tree button",
            );
          await until("the account row of the Library Tree", () =>
            getComputedStyle(pane).display !== "none"
              ? pane.querySelector("[data-library-account]")
              : null,
          );
        },
        { closeSettings },
      );
    const closeNotices = () =>
      obRun(
        run.vaultId,
        async ({ page }) => {
          for (const notice of document.querySelectorAll<HTMLElement>(
            ".notice",
          ))
            notice.click();
          await page.until("the notices to close", () =>
            document.querySelector(".notice") === null ? true : null,
          );
        },
        undefined,
      );
    const libraryRow = { selector: "[data-library-account]" } as const;
    const libraryAction = {
      selector: `.view-actions [aria-label="${m.library_view_account_action()}"]`,
    } as const;
    const openSettingsHome = () =>
      obRun(
        run.vaultId,
        ({ app }) => {
          app.vault.setConfig("settingsPopoutWindow", false);
          app.setting.open();
          app.setting.openTabById("zotlit");
        },
        undefined,
      );
    const focusVaultWindow = () =>
      obRun(
        run.vaultId,
        ({ app, page }) =>
          page.activateLeafWindow(
            app.workspace.getMostRecentLeaf(app.workspace.rootSplit)!,
          ),
        undefined,
      );
    const sendLink = (href: string) => {
      const { binary, args } = obsidianLaunch();
      return execFileAsync(binary, [...args, href], { timeout: 30_000 });
    };
    const screenshotSettingsWindow = async (name: string) => {
      const folder = join(e2eResultsDir(), "screenshots");
      await mkdir(folder, { recursive: true });
      await obRun(
        run.vaultId,
        async ({ app }, { path }) => {
          const win = app.setting.getPopoutWindow() as
            | (Window & {
                electronWindow: {
                  webContents: {
                    capturePage(): Promise<{ toPNG(): Uint8Array }>;
                  };
                };
              })
            | null;
          if (!win) throw new Error("The settings have no window of their own");
          const image = await win.electronWindow.webContents.capturePage();
          (require("node:fs") as typeof import("node:fs")).writeFileSync(
            path,
            image.toPNG(),
          );
        },
        { path: join(folder, `account-${name}.png`) },
      );
    };
    const sessionRecord = () =>
      obRun(
        run.vaultId,
        ({ app }, { key, origin }) => {
          const secret: unknown = app.loadLocalStorage(key);
          const record =
            typeof secret === "string"
              ? (app.secretStorage.getSecret(secret) ?? "")
              : "";
          return {
            held: record !== "",
            ofCloud: record.includes(origin),
            unsettled: record.includes('"unsettled"'),
          };
        },
        { key: SESSION_SECRET_KEY, origin: cloud.accountOrigin },
      );
    const goOnline = () =>
      obRun(
        run.vaultId,
        ({ page }) => {
          const online = page.scratch.accountOnlineFetch;
          if (online !== undefined) window.fetch = online;
          delete page.scratch.accountOnlineFetch;
          delete page.scratch.accountRefusedRevocations;
        },
        undefined,
      );
    const rowShows = (rowName: string, expected: string, what: string) =>
      obRunUntil(
        run.vaultId,
        ({ page }, { rowName }) =>
          page.settingRow(rowName)?.querySelector(".setting-item-description")
            ?.textContent ?? "",
        { rowName },
        { ready: (text) => text.includes(expected), what },
      );

    await using page = new AsyncDisposableStack();
    page.defer(() =>
      obRun(run.vaultId, ({ app }) => app.setting.close(), undefined),
    );
    {
      await using cleanup = new AsyncDisposableStack();
      cleanup.defer(async () => {
        await obRun(
          run.vaultId,
          ({ app }, { key, routes, transactions, sessionKey, secret }) => {
            app.setting.close();
            (
              app.secretStorage as typeof app.secretStorage & {
                deleteSecret(id: string): boolean;
              }
            ).deleteSecret(secret);
            app.saveLocalStorage(sessionKey, null);
            app.saveLocalStorage(key, null);
            for (const name of Object.keys(window.localStorage)) {
              if (!name.startsWith(routes)) continue;
              const route = JSON.parse(
                window.localStorage.getItem(name) ?? "{}",
              ) as { vaultId?: string };
              if (route.vaultId !== app.appId) continue;
              app.saveLocalStorage(
                transactions + name.slice(routes.length),
                null,
              );
              window.localStorage.removeItem(name);
            }
          },
          {
            key: CLOUD_ORIGINS_KEY,
            routes: ROUTE_NAMESPACE,
            transactions: TRANSACTION_NAMESPACE,
            sessionKey: SESSION_SECRET_KEY,
            secret: sessionId,
          },
        );
        await reloadPlugin();
      });
      await obRun(
        run.vaultId,
        ({ app }, { key, origins }) => app.saveLocalStorage(key, origins),
        {
          key: CLOUD_ORIGINS_KEY,
          origins: {
            accountOrigin: cloud.accountOrigin,
            apiOrigin: cloud.apiOrigin,
          },
        },
      );
      {
        await using step = new AsyncDisposableStack();
        const settingsPopout = await obRun(
          run.vaultId,
          ({ app }) => app.vault.getConfig("settingsPopoutWindow"),
          undefined,
        );
        step.defer(() =>
          obRun(
            run.vaultId,
            ({ app }, { settingsPopout }) => {
              app.setting.close();
              app.vault.setConfig("settingsPopoutWindow", settingsPopout);
            },
            { settingsPopout },
          ),
        );
        await obRun(
          run.vaultId,
          ({ app }) => {
            app.vault.setConfig("settingsPopoutWindow", true);
            app.setting.open();
            app.setting.openTabById("zotlit");
          },
          undefined,
        );
        await rowShows(
          m.settings_account_name(),
          m.settings_account_sign_in_desc(),
          "the Account group in the settings window to offer the sign-in",
        );
        const card = await accountCard();
        expect(card).toMatchObject({
          top: [
            "settings_resources",
            "settings_account",
            "settings_profile_folder",
          ],
          heading: false,
          after: m.settings_profile_folder_name(),
        });
        expect(card.before).toContain(m.settings_resources_docs_name());
        expect(card.before).toContain(m.settings_resources_help_name());
        await screenshotSettingsWindow("settings-window-home");
        const windowAttempt = new URL(
          await pressAt(
            {
              row: m.settings_account_name(),
              label: m.settings_account_sign_in_action(),
            },
            "Sign in",
            true,
          ),
        ).searchParams.get("state");
        expect(
          await signInDialog(
            (state) => state === "waiting",
            "the Sign-in dialog to wait for the browser in the settings window",
          ),
        ).toMatchObject({ settingsWindow: true });
        await rowShows(
          m.settings_account_name(),
          m.settings_account_in_progress_desc(),
          "the Account group in the settings window to say that the sign-in is in progress",
        );
        await screenshotSettingsWindow("settings-window-waiting");
        if (process.env.ZOTLIT_RUN_CONTAINER) {
          const stealing = (
            await execFileAsync("herbstclient", [
              "get",
              "focus_stealing_prevention",
            ])
          ).stdout.trim();
          step.defer(async () => {
            await execFileAsync("herbstclient", [
              "set",
              "focus_stealing_prevention",
              stealing,
            ]);
          });
          await execFileAsync("herbstclient", [
            "set",
            "focus_stealing_prevention",
            "false",
          ]);
        }
        await focusVaultWindow();
        const denied = new URL("obsidian://zotlit-auth/callback");
        denied.search = new URLSearchParams({
          state: windowAttempt ?? "",
          error: "access_denied",
          iss: `${cloud.accountOrigin}/api/auth`,
        }).toString();
        await sendLink(denied.href);
        expect(
          await signInDialog(
            (state) => state === "start",
            "the Sign-in dialog in the settings window to show the denied sign-in",
          ),
        ).toMatchObject({ settingsWindow: true });
        expect(
          await obRun(
            run.vaultId,
            ({ app }, { notice }) => {
              const win = app.setting.getPopoutWindow();
              const notices = (doc: Document) =>
                Array.from(
                  doc.querySelectorAll(".notice"),
                  (node) => node.textContent,
                ).filter((text) => text === notice);
              return {
                settingsFocused: win?.document.hasFocus() ?? null,
                vaultFocused: document.hasFocus(),
                settingsNotices: win ? notices(win.document) : null,
                vaultNotices: notices(document),
              };
            },
            { notice: m.notice_account_sign_in_failed() },
          ),
        ).toEqual({
          settingsFocused: true,
          vaultFocused: false,
          settingsNotices: [m.notice_account_sign_in_failed()],
          vaultNotices: [],
        });
        await rowShows(
          m.settings_account_name(),
          m.settings_account_sign_in_failed(),
          "the Account group in the settings window to show the failed sign-in",
        );
        await screenshotSettingsWindow("settings-window-failed");
        await pressAt(
          { dialog: true, label: m.account_sign_in_use_code_action() },
          "Use a code in the settings window",
        );
        const windowCode = await signInDialog(
          (state) => state === "code",
          "the Sign-in dialog in the settings window to show a code",
        );
        expect(windowCode.settingsWindow).toBe(true);
        await pressAt(
          { dialog: true, label: m.account_sign_in_code_copy_action() },
          "Copy code in the settings window",
        );
        expect(
          await obRunUntil(
            run.vaultId,
            () => {
              const { clipboard } =
                require("electron") as typeof import("electron");
              return clipboard.readText();
            },
            undefined,
            {
              ready: (text) => text === windowCode.code,
              what: "the code of the dialog in the settings window to reach the clipboard",
            },
          ),
        ).toBe(windowCode.code);
        await openLibraryView(false);
        await pressAt(libraryRow, "the account row of the Library Tree");
        expect(
          await signInDialog(
            (state) => state === "code",
            "the Sign-in dialog to move to the vault window with the same code",
          ),
        ).toMatchObject({
          code: windowCode.code,
          settingsWindow: false,
          dialogs: 1,
        });
        await obRun(
          run.vaultId,
          ({ app }) => {
            for (const doc of [
              document,
              app.setting.getPopoutWindow()?.document,
            ])
              for (const notice of doc?.querySelectorAll<HTMLElement>(
                ".notice",
              ) ?? [])
                notice.click();
          },
          undefined,
        );
        await answerCode(cloud.accountOrigin, windowCode.code, {
          ...RESEARCHER,
          approve: false,
        });
        expect(
          await signInDialog(
            (state) => state === "start",
            "the Sign-in dialog to offer the sign-in again after the denied code",
          ),
        ).toMatchObject({ settingsWindow: false, dialogs: 1 });
        expect(
          await obRun(
            run.vaultId,
            ({ app }) => ({
              notices: [
                document,
                app.setting.getPopoutWindow()?.document,
              ].flatMap((doc) =>
                Array.from(
                  doc?.querySelectorAll(".notice") ?? [],
                  (node) => node.textContent,
                ),
              ),
            }),
            undefined,
          ),
        ).toEqual({
          notices: [m.notice_account_sign_in_failed()],
        });
        await pressAt(
          { dialog: true, label: m.account_sign_in_use_code_action() },
          "Use a code in the vault window",
        );
        await signInDialog(
          (state) => state === "code",
          "the Sign-in dialog in the vault window to show a new code",
        );
        await pressAt(
          { dialog: true, label: m.account_sign_in_cancel_action() },
          "Cancel in the vault window",
        );
        await signInDialog(
          (state) => state === "closed",
          "Cancel to end the sign-in and close the dialog",
        );
        await obRun(
          run.vaultId,
          ({ app }) => {
            for (const doc of [
              document,
              app.setting.getPopoutWindow()?.document,
            ])
              for (const notice of doc?.querySelectorAll<HTMLElement>(
                ".notice",
              ) ?? [])
                notice.click();
          },
          undefined,
        );
        await rowShows(
          m.settings_account_name(),
          m.settings_account_sign_in_desc(),
          "the account row in the settings window to offer the sign-in after the Cancel",
        );
        const settingsAuthorizeUrl = await pressAt(
          {
            row: m.settings_account_name(),
            label: m.settings_account_sign_in_action(),
          },
          "Sign in in the settings window",
          true,
        );
        expect(
          await signInDialog(
            (state) => state === "waiting",
            "the Sign-in dialog of the settings row to wait for the browser in the settings window",
          ),
        ).toMatchObject({ settingsWindow: true });
        const settingsCallback = await completeSignIn(
          settingsAuthorizeUrl,
          RESEARCHER,
        );
        await obRun(
          run.vaultId,
          ({ app, page }, { rowName }) => {
            const win = app.setting.getPopoutWindow()!;
            page.scratch.accountRowFlashed = false;
            const observer = new MutationObserver((records) => {
              for (const { target } of records)
                if (
                  target.nodeType === Node.ELEMENT_NODE &&
                  (target as Element).classList.contains("is-flashing") &&
                  (target as Element).querySelector(".setting-item-name")
                    ?.textContent === rowName
                )
                  page.scratch.accountRowFlashed = true;
            });
            observer.observe(win.document.body, {
              subtree: true,
              attributes: true,
              attributeFilter: ["class"],
            });
            page.scratch.accountRowObserver = observer;
          },
          { rowName: m.settings_account_name() },
        );
        step.defer(() =>
          obRun(
            run.vaultId,
            ({ page }) => {
              page.scratch.accountRowObserver?.disconnect();
              delete page.scratch.accountRowObserver;
              delete page.scratch.accountRowFlashed;
            },
            undefined,
          ),
        );
        await focusVaultWindow();
        await sendLink(settingsCallback.href);
        await obRunUntil(
          run.vaultId,
          ({ page }) => page.scratch.accountRowFlashed === true,
          undefined,
          {
            ready: (flashed) => flashed,
            what: "the sign-in from the settings row to reveal the account row in the settings window",
          },
        );
        expect(
          await obRunUntil(
            run.vaultId,
            ({ app }, { notice }) => {
              const win = app.setting.getPopoutWindow();
              const notices = (doc: Document) =>
                Array.from(
                  doc.querySelectorAll(".notice"),
                  (node) => node.textContent,
                ).filter((text) => text === notice);
              return {
                settingsFocused: win?.document.hasFocus() ?? null,
                vaultFocused: document.hasFocus(),
                tab: app.setting.activeTab?.id ?? null,
                pages: app.setting.pageStack.length,
                dialog:
                  win?.document.querySelector("[data-zotlit-sign-in]") != null,
                settingsNotices: win ? notices(win.document) : null,
                vaultNotices: notices(document),
              };
            },
            { notice: m.notice_account_signed_in() },
            {
              ready: ({ settingsNotices, vaultNotices }) =>
                (settingsNotices?.length ?? 0) + vaultNotices.length > 0,
              what: "the notice of the sign-in from the settings row",
            },
          ),
        ).toEqual({
          settingsFocused: true,
          vaultFocused: false,
          tab: "zotlit",
          pages: 0,
          dialog: false,
          settingsNotices: [m.notice_account_signed_in()],
          vaultNotices: [],
        });
        await rowShows(
          m.settings_account_name(),
          signedInAs,
          "the account row in the settings window to say who signed in",
        );
        await screenshotSettingsWindow("settings-window-revealed");
        const endedAt = await cloud.endSignIns(researcher.id);
        await pressAt(
          {
            row: m.settings_account_name(),
            selector: ".clickable-icon",
            label: m.settings_account_refresh_action(),
          },
          "Check again in the settings window",
        );
        await rowShows(
          m.settings_account_name(),
          m.settings_account_signed_out_by_server(),
          "the account row in the settings window to say that ZotLit signed the vault out after the cloud ended the sign-ins",
        );
        expect(await sessionRecord()).toEqual({
          held: false,
          ofCloud: false,
          unsettled: false,
        });
        await screenshotSettingsWindow("settings-window-signed-out-by-server");
        await expect
          .poll(
            () => Math.floor(Temporal.Now.instant().epochMilliseconds / 1000),
            { timeout: 2_000 },
          )
          .toBeGreaterThan(endedAt);
      }

      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        m.settings_account_sign_in_desc(),
        "the Account group to offer the sign-in",
      );
      await screenshot("settings-signed-out");

      const withdrawnUrl = await pressAt(
        {
          row: m.settings_account_name(),
          label: m.settings_account_sign_in_action(),
        },
        "Sign in in the settings, for a sign-in that the account row cancels",
        true,
      );
      await signInDialog(
        (state) => state === "waiting",
        "the Sign-in dialog to wait for the browser",
      );
      await closeTopWithEscape();
      await signInDialog(
        (state) => state === "closed",
        "Escape to close the Sign-in dialog above the settings",
      );
      await rowShows(
        m.settings_account_name(),
        m.settings_account_in_progress_desc(),
        "the account row to say that the sign-in is in progress",
      );
      await pressAt(
        {
          row: m.settings_account_name(),
          label: m.account_sign_in_cancel_action(),
        },
        "Cancel in the account row",
      );
      await rowShows(
        m.settings_account_name(),
        m.settings_account_sign_in_cancelled(),
        "the account row to show the sign-in cancelled from the row",
      );
      const withdrawnCallback = await completeSignIn(withdrawnUrl, RESEARCHER);
      await sendLink(withdrawnCallback.href);
      await noticeShows(
        m.notice_account_sign_in_withdrawn(),
        "the notice that names the sign-in cancelled in Obsidian when its callback comes",
      );
      await rowShows(
        m.settings_account_name(),
        m.settings_account_sign_in_desc(),
        "the account row to offer the sign-in after the callback of the cancelled sign-in",
      );

      await suite.wideWindow(cleanup);
      await openLibraryView();
      await libraryRowShows(
        m.library_view_account_sign_in(),
        "the account row of the Library Tree to offer the sign-in",
      );
      const authorizeUrl = await pressAt(
        libraryRow,
        "the account row of the Library Tree",
        true,
      );
      const waitingDialog = await signInDialog(
        (state) => state === "waiting",
        "the Sign-in dialog to wait for the browser",
      );
      expect(waitingDialog.settingsWindow).toBe(false);
      expect(waitingDialog.text).toContain(m.account_sign_in_waiting());
      await libraryRowShows(
        m.library_view_account_signing_in(),
        "the account row of the Library Tree to say Signing in…",
      );
      expect(
        await obRun(
          run.vaultId,
          () => document.querySelector(".modal.mod-settings") === null,
          undefined,
        ),
      ).toBe(true);
      await screenshot("dialog-waiting");

      const callback = await completeSignIn(authorizeUrl, RESEARCHER);
      expect(callback.href).toMatch(/^obsidian:\/\/zotlit-auth\/callback\?/);
      await focusVaultWindow();
      await sendLink(callback.href);
      await signInDialog(
        (state) => state === "closed",
        "the Sign-in dialog to close itself after the sign-in",
      );
      await noticeShows(
        m.notice_account_signed_in(),
        "the notice of the sign-in",
      );
      await libraryRowShows(
        RESEARCHER.name,
        "the account row of the Library Tree to name the signed-in account",
      );
      expect(
        await obRun(
          run.vaultId,
          ({ app }, { label }) => {
            const el =
              app.workspace.getLeavesOfType("zotlit-library")[0]!.view
                .containerEl;
            const pane = el.querySelector<HTMLElement>("[data-library-tree]")!;
            const row = pane.querySelector<HTMLElement>(
              "[data-library-account]",
            )!;
            return {
              action:
                el
                  .querySelector(`.view-actions [aria-label="${label}"]`)
                  ?.querySelector("svg") != null,
              rowIcon: row.querySelector("svg") !== null,
              atBottom:
                pane.getBoundingClientRect().bottom -
                  row.getBoundingClientRect().bottom <
                1,
            };
          },
          { label: m.library_view_account_action() },
        ),
      ).toEqual({ action: true, rowIcon: true, atBottom: true });
      await screenshot("library-view-signed-in");
      expect(
        await obRun(run.vaultId, ({ app }) => app.setting.isOpen, undefined),
      ).toBe(false);

      await obRun(
        run.vaultId,
        ({ app, page }, { rowName }) => {
          app.vault.setConfig("settingsPopoutWindow", false);
          page.scratch.accountRowFlashed = false;
          const observer = new MutationObserver((records) => {
            for (const { target } of records)
              if (
                target instanceof HTMLElement &&
                target.classList.contains("is-flashing") &&
                target.querySelector(".setting-item-name")?.textContent ===
                  rowName
              )
                page.scratch.accountRowFlashed = true;
          });
          observer.observe(document.body, {
            subtree: true,
            attributes: true,
            attributeFilter: ["class"],
          });
          page.scratch.accountRowObserver = observer;
        },
        { rowName: m.settings_account_name() },
      );
      await sendLink("obsidian://zotlit-auth");
      await obRunUntil(
        run.vaultId,
        ({ page }) => page.scratch.accountRowFlashed === true,
        undefined,
        {
          ready: (flashed) => flashed,
          what: "the Continue in Obsidian link of the cloud to reveal the account row in the settings",
        },
      );
      expect(
        await obRun(
          run.vaultId,
          ({ app, page }) => {
            page.scratch.accountRowObserver?.disconnect();
            delete page.scratch.accountRowObserver;
            delete page.scratch.accountRowFlashed;
            return {
              open: app.setting.isOpen,
              tab: app.setting.activeTab?.id ?? null,
              pages: app.setting.pageStack.length,
            };
          },
          undefined,
        ),
      ).toEqual({ open: true, tab: "zotlit", pages: 0 });
      await rowShows(
        m.settings_account_name(),
        m.settings_account_plan_until({
          date: DateTime.toEpochMillis(PLAN_UNTIL),
        }),
        "the account row that the Continue in Obsidian link revealed to show the account",
      );

      expect(
        await pressRevealing(
          libraryRow.selector,
          "the account row of the Library Tree",
        ),
      ).toEqual({ open: true, tab: "zotlit", pages: 0, dialog: false });
      await screenshot("settings-revealed");
      await rowShows(
        m.settings_account_name(),
        m.settings_account_plan_until({
          date: DateTime.toEpochMillis(PLAN_UNTIL),
        }),
        "the revealed account row to show the plan",
      );
      expect(
        await pressAt(
          {
            row: m.settings_account_name(),
            label: m.settings_account_manage_action(),
          },
          "Manage",
          true,
        ),
      ).toBe(`${cloud.accountOrigin}/account`);
      cloud.setPlan(researcher.id, {});
      await pressAt(
        {
          row: m.settings_account_name(),
          selector: ".clickable-icon",
          label: m.settings_account_refresh_action(),
        },
        "Check again",
      );
      await rowShows(
        m.settings_account_name(),
        m.settings_account_plan_none(),
        "the account row to show that the account has no plan after Check again",
      );
      cloud.setPlan(researcher.id, { planUntil: LATER_PLAN_UNTIL });
      await closeNotices();
      expect(
        await pressRevealing(
          libraryAction.selector,
          "the Account action of the Library View",
        ),
      ).toEqual({ open: true, tab: "zotlit", pages: 0, dialog: false });
      await pressAt(
        {
          row: m.settings_account_name(),
          selector: ".clickable-icon",
          label: m.settings_account_refresh_action(),
        },
        "Check again",
      );
      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        signedInAs,
        "the Account group to say who is signed in",
      );
      await rowShows(
        m.settings_account_name(),
        m.settings_account_plan_until({
          date: DateTime.toEpochMillis(LATER_PLAN_UNTIL),
        }),
        "the Account group to show the plan that changed on the website after Check again in the row that the Account action revealed",
      );
      expect(await accountCard()).toMatchObject({
        top: [
          "settings_resources",
          "settings_account",
          "settings_profile_folder",
        ],
        heading: false,
      });
      await screenshot("settings-signed-in");

      const storageRowName = m.settings_account_storage_name();
      const usageOf = (used: string) =>
        m.settings_account_storage_usage({ used, limit: "25 GB" });
      const reopenSettings = async () => {
        await obRun(run.vaultId, ({ app }) => app.setting.close(), undefined);
        await openSettingsHome();
      };
      const storageRowBox = () =>
        obRun(
          run.vaultId,
          ({ page }, { rowName }) => {
            const box = page.settingRow(rowName)?.getBoundingClientRect();
            return box === undefined ? null : Math.round(box.height);
          },
          { rowName: storageRowName },
        );
      const storageShots = async (name: string) => {
        const theme = await obRun(
          run.vaultId,
          ({ app }) => app.vault.getConfig("theme"),
          undefined,
        );
        for (const [look, shown] of [
          ["light", "moonstone"],
          ["dark", "obsidian"],
        ] as const) {
          await obRun(
            run.vaultId,
            ({ app }, { shown }) => app.changeTheme(shown),
            { shown },
          );
          await screenshot(`storage-${name}-${look}`);
        }
        await obRun(
          run.vaultId,
          ({ app }, { theme }) => app.changeTheme(theme),
          {
            theme,
          },
        );
      };
      await rowShows(
        storageRowName,
        usageOf("0 kB"),
        "the storage row to say how much of the plan's storage is used",
      );
      cloud.putFile(researcher.id, {
        key: "STOR2345",
        name: "Paper.pdf",
        bytes: new Uint8Array(2_400),
      });
      await reopenSettings();
      await rowShows(
        storageRowName,
        usageOf("2.4 kB"),
        "the storage row to show a stored file when the settings open again",
      );
      await storageShots("space");
      expect(
        await pressAt(
          {
            row: storageRowName,
            label: m.settings_account_storage_files_action(),
          },
          "Manage files",
          true,
        ),
      ).toBe(`${cloud.accountOrigin}/files`);

      const shownBox = await storageRowBox();
      const reads = cloud.holdAccountReads();
      await reloadPlugin();
      await openSettingsHome();
      await rowShows(
        storageRowName,
        m.settings_account_storage_loading(),
        "the storage row to show at once, with its loading line, while the first read of the account waits",
      );
      const loadingBox = await storageRowBox();
      await storageShots("loading");
      reads.release();
      await rowShows(
        storageRowName,
        usageOf("2.4 kB"),
        "the storage row to show the number when the first read of the account ends",
      );
      expect([loadingBox, await storageRowBox()]).toEqual([shownBox, shownBox]);

      for (const [room, size, used, note] of [
        [
          "near",
          24_800_000_000,
          "24.8 GB",
          m.settings_account_storage_near({ left: "200 MB" }),
        ],
        ["full", 25_400_000_000, "25.4 GB", m.settings_account_storage_full()],
      ] as const) {
        cloud.putFile(researcher.id, {
          key: "STOR2345",
          name: "Paper.pdf",
          bytes: new Uint8Array(2_400),
          reportedSize: size,
        });
        await reopenSettings();
        await rowShows(
          storageRowName,
          usageOf(used),
          `the storage row to show the storage ${room} the quota`,
        );
        await rowShows(
          storageRowName,
          note,
          `the storage row to mark the storage ${room} the quota as the account site does`,
        );
        await rowShows(
          storageRowName,
          m.settings_account_storage_make_space(),
          `the storage row to say how to make space ${room} the quota`,
        );
        await storageShots(room);
      }

      cloud.refuseNext("account", { status: 503 });
      await pressAt(
        {
          row: m.settings_account_name(),
          selector: ".clickable-icon",
          label: m.settings_account_refresh_action(),
        },
        "Check again",
      );
      await obRunUntil(
        run.vaultId,
        ({ page }, { rowName }) =>
          page.settingRow(rowName)?.querySelector(".mod-warning")
            ?.textContent ?? "",
        { rowName: m.settings_account_name() },
        {
          ready: (warning) => warning !== "",
          what: "the account row to show in its warning style that the read failed",
        },
      );
      await rowShows(
        storageRowName,
        usageOf("25.4 GB"),
        "the storage row to keep the last number after a read failed",
      );
      await storageShots("read-failed");
      await reloadPlugin();

      cloud.setPlan(researcher.id, {
        planUntil: DateTime.subtract(DateTime.nowUnsafe(), { days: 1 }),
      });
      await reopenSettings();
      await rowShows(
        storageRowName,
        m.settings_account_storage_ended(),
        "the storage row to say that the plan ended and Zotero can only download, in the month after the plan",
      );
      await storageShots("export-month");

      await obRun(run.vaultId, ({ app }) => app.setting.close(), undefined);
      cloud.setPlan(researcher.id, {});
      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        m.settings_account_plan_none(),
        "the Account group to show the plan that changed on the website when the settings open again, with no Check again",
      );
      await rowShows(
        storageRowName,
        m.settings_account_storage_no_plan(),
        "the storage row to say that Zotero file sync comes with a plan",
      );
      await storageShots("no-plan");
      expect(await signInKeys()).toEqual([]);
      expect(await sessionRecord()).toEqual({
        held: true,
        ofCloud: true,
        unsettled: false,
      });
      sessionId = await obRun(
        run.vaultId,
        ({ app }, { key }) => String(app.loadLocalStorage(key)),
        { key: SESSION_SECRET_KEY },
      );

      await reloadPlugin();
      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        signedInAs,
        "the Account group to show the account again after the plugin reload",
      );
      await openLibraryView();
      await libraryRowShows(
        RESEARCHER.name,
        "the account row of the Library Tree to name the account again after the plugin reload",
      );

      await cloud.closeAccountHost();
      await reloadPlugin();
      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        m.settings_account_load_failed_connection(),
        "the Account group to keep the sign-in with the connection line at a start while the account host refuses each connection",
      );
      await obRun(
        run.vaultId,
        ({ page }) =>
          page.observeFor(
            6000,
            "5 s pass after the failed start with no drop of the sign-in",
          ),
        undefined,
      );
      await screenshot("start-host-closed");
      await rowShows(
        m.settings_account_name(),
        m.settings_account_load_failed_connection(),
        "the Account group to keep the sign-in with the connection line 6 s after the failed start",
      );
      expect(await sessionRecord()).toEqual({
        held: true,
        ofCloud: true,
        unsettled: false,
      });
      await cloud.openAccountHost();
      await pressAt(
        {
          row: m.settings_account_name(),
          selector: ".clickable-icon",
          label: m.settings_account_refresh_action(),
        },
        "Check again",
      );
      await rowShows(
        m.settings_account_name(),
        signedInAs,
        "the Account group to show the account at Check again once the account host answers",
      );

      await obRun(run.vaultId, ({ app }) => app.setting.close(), undefined);
      cloud.closeAccountHostAt("request");
      await reloadPlugin();
      await expect
        .poll(() => sessionRecord(), { timeout: 15_000 })
        .toEqual({ held: true, ofCloud: true, unsettled: true });
      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        m.settings_account_load_failed_connection(),
        "the Account group to keep the sign-in with the connection line after the refresh of a start left and got no answer, while the account host refuses each connection",
      );
      await obRun(
        run.vaultId,
        ({ page }) =>
          page.observeFor(
            6000,
            "5 s pass after the lost refresh with no drop of the sign-in",
          ),
        undefined,
      );
      await screenshot("refresh-answer-lost");
      await rowShows(
        m.settings_account_name(),
        m.settings_account_load_failed_connection(),
        "the Account group to keep the sign-in with the connection line 6 s after the lost refresh",
      );
      expect(await sessionRecord()).toEqual({
        held: true,
        ofCloud: true,
        unsettled: true,
      });
      await cloud.openAccountHost();
      await obRun(run.vaultId, ({ app }) => app.setting.close(), undefined);
      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        signedInAs,
        "the Account group to show the account when the settings open again once the account host answers, with no Check again and no sign-in",
      );
      expect(await sessionRecord()).toEqual({
        held: true,
        ofCloud: true,
        unsettled: false,
      });

      cleanup.defer(goOnline);
      await obRun(
        run.vaultId,
        ({ page }, { revoke }) => {
          performance.clearResourceTimings();
          const online = window.fetch;
          page.scratch.accountOnlineFetch = online;
          page.scratch.accountRefusedRevocations = 0;
          window.fetch = (input, init) => {
            if (
              (input instanceof Request ? input.url : String(input)) !== revoke
            )
              return online(input, init);
            page.scratch.accountRefusedRevocations =
              (page.scratch.accountRefusedRevocations ?? 0) + 1;
            return Promise.reject(new TypeError("Failed to fetch"));
          };
        },
        { revoke: `${cloud.accountOrigin}/api/auth/oauth2/revoke` },
      );
      await pressRevealing(
        libraryRow.selector,
        "the account row of the Library Tree",
      );
      await pressAt(
        {
          row: m.settings_account_name(),
          label: m.settings_account_sign_out_action(),
        },
        "Sign out",
      );
      await rowShows(
        m.settings_account_name(),
        m.settings_account_sign_out_pending(),
        "the account row to say that ZotLit finishes the sign-out on the server when the vault is online",
      );
      await libraryRowShows(
        m.library_view_account_sign_in(),
        "the account row of the Library Tree to offer the sign-in after the sign-out",
      );
      await obRunUntil(
        run.vaultId,
        ({ page }) => page.scratch.accountRefusedRevocations ?? 0,
        undefined,
        {
          ready: (refused) => refused === 1,
          what: "the revocation of the sign-out to fail while the cloud cannot be reached",
        },
      );

      await goOnline();
      await reloadPlugin();
      await openSettingsHome();
      const revocations = await obRunUntil(
        run.vaultId,
        (_context, { url }) =>
          performance
            .getEntriesByName(url, "resource")
            .map(
              (entry) => (entry as PerformanceResourceTiming).responseStatus,
            ),
        { url: `${cloud.accountOrigin}/api/auth/oauth2/revoke` },
        {
          ready: (answers) => answers.length > 0,
          what: "the start-up to send the queued revocation of the sign-out and get its answer",
        },
      );
      expect(revocations).toEqual([200]);
      expect(await sessionRecord()).toEqual({
        held: false,
        ofCloud: false,
        unsettled: false,
      });
      await obRunUntil(
        run.vaultId,
        ({ page }, { rowName }) =>
          page.settingRow(rowName)?.querySelector(".setting-item-description")
            ?.textContent ?? "",
        { rowName: m.settings_account_name() },
        {
          ready: (text) =>
            text.includes(m.settings_account_sign_in_desc()) &&
            !text.includes(m.settings_account_sign_out_pending()),
          what: "the account row to drop the pending line once the start-up confirms the sign-out",
        },
      );

      await openLibraryView();
      await pressAt(
        libraryAction,
        "the Account action of the Library View",
        true,
      );
      await signInDialog(
        (state) => state === "waiting",
        "the Sign-in dialog of the Account action to wait for the browser",
      );
      await pressAt(
        { dialog: true, label: m.account_sign_in_use_code_action() },
        "Use a code",
      );
      const codeDialog = await signInDialog(
        (state) => state === "code",
        "the Sign-in dialog to show the sign-in code and its address",
      );
      expect(codeDialog.text).toContain(
        m.account_sign_in_code_desc({
          address: `${cloud.accountOrigin}/device`,
        }),
      );
      const shownCode = codeDialog.code;
      expect(shownCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      await screenshot("dialog-code");
      expect(
        await pressAt(
          { dialog: true, label: m.account_sign_in_code_open_action() },
          "Open sign-in page",
          true,
        ),
      ).toBe(
        `${cloud.accountOrigin}/device?user_code=${shownCode.replace("-", "")}`,
      );
      await pressAt(
        { dialog: true, label: m.account_sign_in_code_copy_action() },
        "Copy code",
      );
      expect(
        await obRunUntil(
          run.vaultId,
          (_context, { notice }) => {
            const { clipboard } =
              require("electron") as typeof import("electron");
            return {
              clipboard: clipboard.readText(),
              notice: Array.from(
                document.querySelectorAll(".notice"),
                (node) => node.textContent,
              ).includes(notice),
            };
          },
          { notice: m.account_sign_in_code_copied() },
          {
            ready: ({ clipboard, notice }) =>
              notice && !clipboard.includes("user_code="),
            what: "the sign-in code to reach the clipboard with its notice",
          },
        ),
      ).toEqual({ clipboard: shownCode, notice: true });
      await pressAt(
        { dialog: true, label: m.account_sign_in_code_copy_link_action() },
        "Copy link",
      );
      expect(
        await obRunUntil(
          run.vaultId,
          () => {
            const { clipboard } =
              require("electron") as typeof import("electron");
            return clipboard.readText();
          },
          undefined,
          {
            ready: (text) => text.includes("user_code="),
            what: "the link with the sign-in code to reach the clipboard",
          },
        ),
      ).toBe(
        `${cloud.accountOrigin}/device?user_code=${shownCode.replace("-", "")}`,
      );
      await closeTopWithEscape();
      await signInDialog(
        (state) => state === "closed",
        "Escape to close the Sign-in dialog",
      );
      await libraryRowShows(
        m.library_view_account_signing_in(),
        "the account row of the Library Tree to say Signing in… after the dialog closed",
      );
      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        m.settings_account_in_progress_desc(),
        "the Account group to say that the sign-in is in progress",
      );
      await screenshot("settings-continue");
      await pressAt(
        {
          row: m.settings_account_name(),
          label: m.settings_account_continue_action(),
        },
        "Continue",
      );
      expect(
        (
          await signInDialog(
            (state) => state === "code",
            "Continue to open the Sign-in dialog with the same code",
          )
        ).code,
      ).toBe(shownCode);
      await screenshot("dialog-over-settings");
      await closeTopWithEscape();
      await signInDialog(
        (state) => state === "closed",
        "Escape to close the Sign-in dialog above the settings",
      );
      await obRun(run.vaultId, ({ app }) => app.setting.close(), undefined);
      await answerCode(cloud.accountOrigin, shownCode, RESEARCHER);
      await noticeShows(
        m.notice_account_signed_in(),
        "the notice of the code sign-in while the dialog is closed",
      );
      expect(
        await obRun(run.vaultId, ({ app }) => app.setting.isOpen, undefined),
      ).toBe(false);
      await libraryRowShows(
        RESEARCHER.name,
        "the account row of the Library Tree to name the account after the code was allowed",
      );
      await screenshot("signed-in-with-code");
      expect(await sessionRecord()).toEqual({
        held: true,
        ofCloud: true,
        unsettled: false,
      });
      codeSessionId = await obRun(
        run.vaultId,
        ({ app }, { key }) => String(app.loadLocalStorage(key)),
        { key: SESSION_SECRET_KEY },
      );
      await openSettingsHome();
      await rowShows(
        m.settings_account_name(),
        signedInAs,
        "the Account group to show the account of the code sign-in",
      );
      await pressAt(
        {
          row: m.settings_account_name(),
          label: m.settings_account_sign_out_action(),
        },
        "Sign out",
      );
      await rowShows(
        m.settings_account_name(),
        m.settings_account_sign_in_desc(),
        "the Account group to offer the sign-in after the sign-out of the code session",
      );
      await libraryRowShows(
        m.library_view_account_sign_in(),
        "the account row of the Library Tree to offer the sign-in after the sign-out",
      );
      expect(
        await obRunUntil(
          run.vaultId,
          (_context, { url }) =>
            performance
              .getEntriesByName(url, "resource")
              .map(
                (entry) => (entry as PerformanceResourceTiming).responseStatus,
              ),
          { url: `${cloud.accountOrigin}/api/auth/oauth2/revoke` },
          {
            ready: (answers) => answers.length > 1,
            what: "the revocation of the code session to get its answer",
          },
        ),
      ).toEqual([200, 200]);
      expect(await sessionRecord()).toEqual({
        held: false,
        ofCloud: false,
        unsettled: false,
      });
    }

    expect(
      await obRun(
        run.vaultId,
        ({ app }, { secrets }) =>
          secrets.some((secret) =>
            app.secretStorage.listSecrets().includes(secret),
          ),
        { secrets: [sessionId, codeSessionId] },
      ),
    ).toBe(false);
  }, 180_000);
});
