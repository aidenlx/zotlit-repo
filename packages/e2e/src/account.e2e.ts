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
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { cli, obRun, obRunUntil } from "./obsidian-cli.ts";
import { e2eResultsDir } from "./results-dir.ts";

declare module "./page-helpers.ts" {
  interface PageScratch {
    accountOnlineFetch?: typeof fetch;
    accountRefusedRevocations?: number;
  }
}

const execFileAsync = promisify(execFile);

const RESEARCHER = {
  email: "ada@example.edu",
  name: "Ada",
  password: "a long test password",
};
const PLAN_UNTIL = DateTime.toDateUtc(
  DateTime.makeUnsafe("2099-06-15T12:00:00Z"),
);

describe.skipIf(!reachable)("Account", () => {
  registerEndToEndRunHooks();

  it("signs in through the browser, shows the account again after a plugin reload, and signs out while the cloud cannot be reached until the next start confirms the sign-out, then signs in with a code when the browser cannot return to Obsidian", async () => {
    const m = run.m;
    await using cloud = await startCloud();
    await cloud.createAccount({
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
    let sessionId = "";
    let codeSessionId = "";
    const press = (rowName: string, label: string, what: string) =>
      obRun(
        run.vaultId,
        ({ page }, { rowName, label, what }) => {
          page.press(
            Array.from(
              page.settingRow(rowName)?.querySelectorAll("button") ?? [],
            ).find((button) => button.textContent === label),
            what,
          );
        },
        { rowName, label, what },
      );
    const sessionRecord = () =>
      obRun(
        run.vaultId,
        ({ app }, { key, origin }) => {
          const secret: unknown = app.loadLocalStorage(key);
          const record =
            typeof secret === "string"
              ? (app.secretStorage.getSecret(secret) ?? "")
              : "";
          return { held: record !== "", ofCloud: record.includes(origin) };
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
      await openProfilesSettings(run.vaultId, "settings_page_account");
      await rowShows(
        m.settings_account_sign_in_name(),
        m.settings_account_sign_in_desc(),
        "the Account page to offer the sign-in",
      );
      await screenshot("signed-out");

      const authorizeUrl = await obRun(
        run.vaultId,
        async ({ page }, { rowName, label }) => {
          const native = window.open;
          const opened: string[] = [];
          window.open = (url) => {
            opened.push(String(url));
            return null;
          };
          try {
            page.press(
              Array.from(
                page.settingRow(rowName)?.querySelectorAll("button") ?? [],
              ).find((button) => button.textContent === label),
              "Sign in",
            );
            return await page.until(
              "the sign-in page to open in the browser",
              () => opened[0] ?? null,
              10_000,
            );
          } finally {
            window.open = native;
          }
        },
        {
          rowName: m.settings_account_sign_in_name(),
          label: m.settings_account_sign_in_action(),
        },
      );
      await rowShows(
        m.settings_account_sign_in_name(),
        m.settings_account_waiting_desc(),
        "the Account page to wait for the browser",
      );
      await screenshot("signing-in");

      const callback = await completeSignIn(authorizeUrl, RESEARCHER);
      expect(callback.href).toMatch(/^obsidian:\/\/zotlit-auth\/callback\?/);
      await obRun(
        run.vaultId,
        () => {
          (require("@electron/remote") as typeof import("@electron/remote"))
            .getCurrentWindow()
            .focus();
        },
        undefined,
      );
      await obRunUntil(run.vaultId, () => document.hasFocus(), undefined, {
        what: "the window of the vault to take the focus",
      });
      const { binary, args } = obsidianLaunch();
      await execFileAsync(binary, [...args, callback.href], {
        timeout: 30_000,
      });

      await rowShows(
        m.settings_account_email_name(),
        RESEARCHER.email,
        "the Account page to show the e-mail address of the account",
      );
      await rowShows(
        m.settings_account_plan_name(),
        m.settings_account_plan_until({ date: PLAN_UNTIL.getTime() }),
        "the Account page to show the last day of the plan",
      );
      await screenshot("signed-in");
      expect(await signInKeys()).toEqual([]);
      expect(await sessionRecord()).toEqual({ held: true, ofCloud: true });
      sessionId = await obRun(
        run.vaultId,
        ({ app }, { key }) => String(app.loadLocalStorage(key)),
        { key: SESSION_SECRET_KEY },
      );

      await reloadPlugin();
      await openProfilesSettings(run.vaultId, "settings_page_account");
      await rowShows(
        m.settings_account_email_name(),
        RESEARCHER.email,
        "the Account page to show the account again after the plugin reload",
      );
      await screenshot("signed-in-after-reload");

      cleanup.defer(goOnline);
      await obRun(
        run.vaultId,
        ({ page }, { rowName, label, revoke }) => {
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
          page.press(
            Array.from(
              page.settingRow(rowName)?.querySelectorAll("button") ?? [],
            ).find((button) => button.textContent === label),
            "Sign out",
          );
        },
        {
          rowName: m.settings_account_sign_out_name(),
          label: m.settings_account_sign_out_action(),
          revoke: `${cloud.accountOrigin}/api/auth/oauth2/revoke`,
        },
      );
      await rowShows(
        m.settings_account_sign_in_name(),
        m.settings_account_sign_in_desc(),
        "the Account page to offer the sign-in after the sign-out",
      );
      await screenshot("signed-out-after-sign-out");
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
      await openProfilesSettings(run.vaultId, "settings_page_account");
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
      expect(await sessionRecord()).toEqual({ held: false, ofCloud: false });

      await obRun(
        run.vaultId,
        async ({ page }, { rowName, label }) => {
          const native = window.open;
          let opened = false;
          window.open = () => {
            opened = true;
            return null;
          };
          try {
            page.press(
              Array.from(
                page.settingRow(rowName)?.querySelectorAll("button") ?? [],
              ).find((button) => button.textContent === label),
              "Sign in",
            );
            await page.until(
              "the sign-in page to open in the browser",
              () => (opened ? true : null),
              10_000,
            );
          } finally {
            window.open = native;
          }
        },
        {
          rowName: m.settings_account_sign_in_name(),
          label: m.settings_account_sign_in_action(),
        },
      );
      await rowShows(
        m.settings_account_use_code_name(),
        m.settings_account_use_code_desc(),
        "the Account page to offer a sign-in with a code",
      );
      await press(
        m.settings_account_use_code_name(),
        m.settings_account_use_code_action(),
        "Use a code",
      );
      const codeText = await rowShows(
        m.settings_account_code_name(),
        `${cloud.accountOrigin}/device`,
        "the Account page to show the sign-in code and its address",
      );
      expect(codeText).toBe(
        m.settings_account_code_desc({
          address: `${cloud.accountOrigin}/device`,
        }),
      );
      const rowText = await obRun(
        run.vaultId,
        ({ page }, { rowName }) =>
          page.settingRow(rowName)?.querySelector(".setting-item-info")
            ?.textContent ?? "",
        { rowName: m.settings_account_code_name() },
      );
      const shownCode = /[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(rowText)?.[0] ?? "";
      expect(shownCode).not.toBe("");
      await screenshot("code-shown");
      await press(
        m.settings_account_code_name(),
        m.settings_account_code_copy_link_action(),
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
      await answerCode(cloud.accountOrigin, shownCode, RESEARCHER);
      await rowShows(
        m.settings_account_email_name(),
        RESEARCHER.email,
        "the Account page to show the account after the code was allowed",
      );
      await screenshot("signed-in-with-code");
      expect(await sessionRecord()).toEqual({ held: true, ofCloud: true });
      codeSessionId = await obRun(
        run.vaultId,
        ({ app }, { key }) => String(app.loadLocalStorage(key)),
        { key: SESSION_SECRET_KEY },
      );
      await press(
        m.settings_account_sign_out_name(),
        m.settings_account_sign_out_action(),
        "Sign out",
      );
      await rowShows(
        m.settings_account_sign_in_name(),
        m.settings_account_sign_in_desc(),
        "the Account page to offer the sign-in after the sign-out of the code session",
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
      expect(await sessionRecord()).toEqual({ held: false, ofCloud: false });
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
  });
});
