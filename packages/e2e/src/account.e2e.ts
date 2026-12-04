import { DateTime, Effect } from "effect";
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import {
  CLOUD_ORIGINS_KEY,
  ROUTE_NAMESPACE,
  sessionSecretId,
  VERIFIER_NAMESPACE,
} from "@zotlit/account/obsidian/storage.ts";
import { completeSignIn, startCloud } from "@zotlit/cloud-testing";

import { obsidianLaunch } from "./container-obsidian.ts";
import { reachable } from "./e2e-run-fixture.ts";
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { cli, obRun, obRunUntil } from "./obsidian-cli.ts";
import { e2eResultsDir } from "./results-dir.ts";

const execFileAsync = promisify(execFile);

const RESEARCHER = {
  email: "ada@example.edu",
  name: "Ada",
  password: "a long test password",
};
const PERIOD_END = DateTime.toDateUtc(
  DateTime.makeUnsafe("2099-06-15T12:00:00Z"),
);

describe.skipIf(!reachable)("Account", () => {
  registerEndToEndRunHooks();

  it("signs in through the browser, shows the account again after a plugin reload, and signs out", async () => {
    const m = run.m;
    await using cloud = await startCloud();
    await cloud.createAccount({
      ...RESEARCHER,
      plan: "pro",
      interval: "year",
      periodEnd: PERIOD_END,
      ending: false,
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
    const sessionId = await Effect.runPromise(
      sessionSecretId(
        await obRun(run.vaultId, ({ app }) => app.appId, undefined),
      ),
    );
    const sessionRecord = () =>
      obRun(
        run.vaultId,
        ({ app }, { secret, origin }) => {
          const record = app.secretStorage.getSecret(secret) ?? "";
          return { held: record !== "", ofCloud: record.includes(origin) };
        },
        { secret: sessionId, origin: cloud.accountOrigin },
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
          ({ app }, { key, routes, verifiers, secret }) => {
            app.setting.close();
            (
              app.secretStorage as typeof app.secretStorage & {
                deleteSecret(id: string): boolean;
              }
            ).deleteSecret(secret);
            app.saveLocalStorage(key, null);
            for (const name of Object.keys(window.localStorage)) {
              if (!name.startsWith(routes)) continue;
              const route = JSON.parse(
                window.localStorage.getItem(name) ?? "{}",
              ) as { vaultId?: string };
              if (route.vaultId !== app.appId) continue;
              app.saveLocalStorage(verifiers + name.slice(routes.length), null);
              window.localStorage.removeItem(name);
            }
          },
          {
            key: CLOUD_ORIGINS_KEY,
            routes: ROUTE_NAMESPACE,
            verifiers: VERIFIER_NAMESPACE,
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
        m.settings_account_plan_renews({
          plan: m.settings_account_plan_yearly({
            plan: m.settings_account_plan_pro(),
          }),
          date: PERIOD_END.getTime(),
        }),
        "the Account page to show the plan with its period",
      );
      await screenshot("signed-in");
      expect(await signInKeys()).toEqual([]);
      expect(await sessionRecord()).toEqual({ held: true, ofCloud: true });

      await reloadPlugin();
      await openProfilesSettings(run.vaultId, "settings_page_account");
      await rowShows(
        m.settings_account_email_name(),
        RESEARCHER.email,
        "the Account page to show the account again after the plugin reload",
      );
      await screenshot("signed-in-after-reload");

      await obRun(
        run.vaultId,
        ({ page }, { rowName, label }) => {
          performance.clearResourceTimings();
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
        },
      );
      await rowShows(
        m.settings_account_sign_in_name(),
        m.settings_account_sign_in_desc(),
        "the Account page to offer the sign-in after the sign-out",
      );
      await screenshot("signed-out-after-sign-out");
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
          what: "the revocation request of the sign-out to get its answer",
        },
      );
      expect(revocations).toEqual([200]);
      expect(await sessionRecord()).toEqual({ held: false, ofCloud: false });
    }

    expect(
      await obRun(
        run.vaultId,
        ({ app }, { secret }) =>
          app.secretStorage.listSecrets().includes(secret),
        { secret: sessionId },
      ),
    ).toBe(false);
  });
});
