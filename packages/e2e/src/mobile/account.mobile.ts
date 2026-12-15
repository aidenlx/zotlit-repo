import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import {
  CLOUD_ORIGINS_KEY,
  SESSION_SECRET_KEY,
} from "@zotlit/account/obsidian/storage.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  ACCOUNT_ORIGIN,
  activityStack,
  activityStarts,
  adb,
  API_ORIGIN,
  inChrome,
  inObsidian,
  savedLogcat,
  screenshot,
  topActivity,
  waitForDevice,
} from "./android.ts";

import { e2eResultsDir } from "#results-dir.ts";

const EMAIL = "oauth-suite@zotlit.test";
const PASSWORD = process.env.ZOTLIT_E2E_CLOUD_PASSWORD ?? "";
const CUSTOM_TAB =
  "com.android.chrome/org.chromium.chrome.browser.customtabs.CustomTabActivity";
const OBSIDIAN = "md.obsidian/.MainActivity";
const BROWSER_CONTROLLER =
  "md.obsidian/com.capacitorjs.plugins.browser.BrowserControllerActivity";

const rowText = (rowName: string) =>
  inObsidian(
    ({ app }, { rowName }) =>
      Array.from(app.setting.containerEl.querySelectorAll(".setting-item"))
        .find(
          (row) =>
            row.querySelector(".setting-item-name")?.textContent === rowName,
        )
        ?.querySelector(".setting-item-description")?.textContent ?? "",
    { rowName },
  );

const rowShows = (rowName: string, expected: string, what: string) =>
  waitForDevice(() => rowText(rowName), {
    ready: (text) => text.includes(expected),
    what,
  });

const press = (rowName: string, label: string) =>
  inObsidian(
    ({ app }, { rowName, label }) => {
      const row = Array.from(
        app.setting.containerEl.querySelectorAll(".setting-item"),
      ).find(
        (candidate) =>
          candidate.querySelector(".setting-item-name")?.textContent ===
          rowName,
      );
      const button = Array.from(row?.querySelectorAll("button") ?? []).find(
        (candidate) => candidate.textContent === label,
      );
      if (!button) throw new Error(`The row ${rowName} has no ${label}`);
      button.click();
    },
    { rowName, label },
  );

const signInDialog = (ready: (state: string) => boolean, what: string) =>
  waitForDevice(
    () =>
      inObsidian(() => {
        const el = document.querySelector<HTMLElement>("[data-zotlit-sign-in]");
        return {
          state: el?.getAttribute("data-state") ?? "closed",
          text: el?.textContent ?? "",
          code: el?.querySelector("[data-sign-in-code]")?.textContent ?? "",
        };
      }, undefined),
    { ready: ({ state }) => ready(state), what },
  );

const pressInDialog = (label: string) =>
  inObsidian(
    (_context, { label }) => {
      const button = Array.from(
        document.querySelectorAll<HTMLElement>("[data-zotlit-sign-in] button"),
      ).find((candidate) => candidate.textContent === label);
      if (!button) throw new Error(`The Sign-in dialog has no ${label}`);
      button.click();
    },
    { label },
  );

const customTabOnTop = (what: string) =>
  waitForDevice(topActivity, {
    ready: (top) => top === CUSTOM_TAB,
    what,
  });

const obsidianOnTopWithoutTab = (what: string, timeoutMs?: number) =>
  waitForDevice(activityStack, {
    ready: ({ top, history }) =>
      top === OBSIDIAN &&
      !history.includes(CUSTOM_TAB) &&
      !history.includes(BROWSER_CONTROLLER),
    what,
    timeoutMs,
  });

const pageOpenings = async () =>
  (await activityStarts()).flatMap((line) => {
    if (
      line.includes(`dat=${ACCOUNT_ORIGIN}/`) &&
      line.includes(
        "cmp=com.android.chrome/com.google.android.apps.chrome.IntentDispatcher",
      )
    )
      return ["account page sent by Obsidian"];
    if (line.includes(`cmp=${BROWSER_CONTROLLER} (has extras)`))
      return ["close of the in-app browser"];
    if (line.includes(`cmp=${CUSTOM_TAB}`)) return ["in-app browser"];
    if (
      line.includes("dat=obsidian://zotlit-auth/") &&
      line.includes("category.BROWSABLE")
    )
      return ["obsidian link from the browser"];
    return [];
  });

const expectHandBack = (openings: string[]) => {
  expect(openings).toEqual([
    "account page sent by Obsidian",
    "in-app browser",
    "obsidian link from the browser",
  ]);
};

const chromePage = () =>
  waitForDevice(
    () =>
      inChrome(
        ({ document }) => ({
          heading: document.querySelector("h1")?.textContent ?? "",
          fields: Array.from(document.querySelectorAll("label"), (label) =>
            label.textContent.trim(),
          ),
          address: performance.getEntriesByType("navigation")[0]?.name ?? "",
        }),
        undefined,
      ),
    {
      ready: (page) => page.heading !== "",
      what: "the in-app browser to show a page of the account site",
    },
  );

const signInInChrome = () =>
  inChrome(
    async ({ document }, { email, password }) => {
      const hydrated = (el: Element) =>
        Object.keys(el).some((key) => key.startsWith("__reactProps"));
      const field = (label: string) => {
        const named = Array.from(document.querySelectorAll("label")).find(
          (candidate) => candidate.textContent.trim() === label,
        );
        const input = named ? document.getElementById(named.htmlFor) : null;
        return input instanceof HTMLInputElement &&
          !input.readOnly &&
          hydrated(input)
          ? input
          : undefined;
      };
      const button = (label: string) =>
        Array.from(document.querySelectorAll("button")).find(
          (candidate) =>
            candidate.textContent.trim() === label &&
            !candidate.disabled &&
            hydrated(candidate),
        );
      const shown = async <T>(find: () => T | undefined, what: string) => {
        for (let attempt = 0; attempt < 60; attempt++) {
          const found = find();
          if (found) return found;
          await new Promise((wait) => setTimeout(wait, 250));
        }
        throw new Error(`The sign-in page shows no ${what}`);
      };
      (await shown(() => field("Email"), "Email field")).value = email;
      (await shown(() => button("Continue"), "Continue")).click();
      (await shown(() => button("Use a password"), "Use a password")).click();
      (await shown(() => field("Password"), "Password field")).value = password;
      (await shown(() => button("Sign in"), "Sign in")).click();
    },
    { email: EMAIL, password: PASSWORD },
  );

const CONSENT_HEADING = "Allow ZotLit for Obsidian?";

const consentOrObsidian = () =>
  waitForDevice(
    async () => {
      if ((await topActivity()) === OBSIDIAN) return "obsidian";
      return inChrome(
        ({ document }, { heading }) => {
          const allow = Array.from(document.querySelectorAll("button")).find(
            (button) => button.textContent.trim() === "Allow",
          );
          return document.querySelector("h1")?.textContent === heading &&
            allow !== undefined &&
            Object.keys(allow).some((key) => key.startsWith("__reactProps"))
            ? "consent"
            : "other";
        },
        { heading: CONSENT_HEADING },
      );
    },
    {
      ready: (state) => state !== "other",
      what: "the browser to return to Obsidian or to ask for the consent after the sign-in",
    },
  );

const pressInChrome = (label: string) =>
  inChrome(
    async ({ document }, { label }) => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const button = Array.from(document.querySelectorAll("button")).find(
          (candidate) =>
            candidate.textContent.trim() === label && !candidate.disabled,
        );
        if (button) {
          button.click();
          return;
        }
        await new Promise((wait) => setTimeout(wait, 250));
      }
      throw new Error(`The account site shows no ${label}`);
    },
    { label },
  );

const sessionRecord = () =>
  inObsidian(
    ({ app }, { key, origin }) => {
      const secret = app.loadLocalStorage(key);
      const record =
        typeof secret === "string"
          ? (app.secretStorage.getSecret(secret) ?? "")
          : "";
      return { held: record !== "", ofCloud: record.includes(origin) };
    },
    { key: SESSION_SECRET_KEY, origin: ACCOUNT_ORIGIN },
  );

const capture = (name: string) =>
  screenshot(join(e2eResultsDir(), `account-${name}.png`));

async function assertCloudRunning() {
  for (const origin of [ACCOUNT_ORIGIN, API_ORIGIN]) {
    try {
      await fetch(origin, { signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new Error(
        `No zotlit-cloud development server answers at ${origin}. Start both servers as the Local development section of the zotlit-cloud guide says.`,
      );
    }
  }
  if (!process.env.ZOTLIT_E2E_CLOUD_PASSWORD)
    throw new Error(
      "Set ZOTLIT_E2E_CLOUD_PASSWORD to the password of the zotlit-cloud development seed.",
    );
}

describe("Account on Android", () => {
  beforeAll(assertCloudRunning);

  it("signs in from the settings row through the Sign-in dialog on the real sign-in page in the in-app browser, which returns to Obsidian by itself; signs out with the in-app browser closing by itself; then the next sign-in asks for the account again, and a code sign-in in the dialog above the settings through Open sign-in page closes the code page by itself", async ({
    onTestFailed,
  }) => {
    onTestFailed(async () => {
      await capture("failure");
      await writeFile(join(e2eResultsDir(), "logcat.txt"), await savedLogcat());
    });
    expect(PASSWORD).not.toBe("");
    await waitForDevice(
      () =>
        inObsidian(
          ({ app }, { key, origins }) => {
            app.saveLocalStorage(key, origins);
            app.setting.open();
            const tab = app.setting.openTabById("zotlit");
            if (!tab) {
              app.setting.close();
              return false;
            }
            return true;
          },
          {
            key: CLOUD_ORIGINS_KEY,
            origins: { accountOrigin: ACCOUNT_ORIGIN, apiOrigin: API_ORIGIN },
          },
        ),
      {
        ready: (opened) => opened === true,
        what: "the ZotLit settings to open on the page with the Account group",
      },
    );
    await rowShows(
      m.settings_account_name(),
      m.settings_account_sign_in_desc(),
      "the Account group to offer the sign-in",
    );

    await adb(["logcat", "-c"]);
    await press(m.settings_account_name(), m.settings_account_sign_in_action());
    await signInDialog(
      (state) => state === "waiting",
      "the Sign-in dialog to wait for the in-app browser",
    );
    await customTabOnTop("the sign-in page to open in the in-app browser");
    const signInPage = await chromePage();
    expect(signInPage.heading).toBe("Sign in to ZotLit");
    const authorize = new URL(signInPage.address);
    expect(authorize.origin).toBe(ACCOUNT_ORIGIN);
    expect(authorize.searchParams.get("client_id")).toBe("zotlit-obsidian");
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      "obsidian://zotlit-auth/callback",
    );
    await capture("sign-in-page");
    await signInInChrome();
    if ((await consentOrObsidian()) === "consent") {
      await capture("consent");
      await pressInChrome("Allow");
    }
    await obsidianOnTopWithoutTab(
      "the browser to return to Obsidian and close the in-app browser after the sign-in",
    );
    await rowShows(
      m.settings_account_name(),
      EMAIL,
      "the Account group to show the e-mail address of the account",
    );
    await rowShows(
      m.settings_account_name(),
      m.settings_account_plan_none(),
      "the Account group to show the plan of the account",
    );
    await signInDialog(
      (state) => state === "closed",
      "the Sign-in dialog to close itself after the sign-in",
    );
    await capture("signed-in");
    expect(
      await inObsidian(
        () =>
          Object.keys(window.localStorage).filter((key) =>
            key.includes("zotlit-auth-"),
          ),
        undefined,
      ),
    ).toEqual([]);
    expect(await sessionRecord()).toEqual({ held: true, ofCloud: true });

    const refreshToken = await inObsidian(
      ({ app }, { key }) =>
        (
          JSON.parse(
            app.secretStorage.getSecret(String(app.loadLocalStorage(key))) ??
              "{}",
          ) as { refreshToken?: string }
        ).refreshToken ?? "",
      { key: SESSION_SECRET_KEY },
    );
    expectHandBack(await pageOpenings());
    await adb(["logcat", "-c"]);
    await press(
      m.settings_account_name(),
      m.settings_account_sign_out_action(),
    );
    await rowShows(
      m.settings_account_name(),
      m.settings_account_sign_in_desc(),
      "the Account group to offer the sign-in after the sign-out",
    );
    await obsidianOnTopWithoutTab(
      "the sign-out page to return to Obsidian and close the in-app browser",
    );
    expect(await sessionRecord()).toEqual({ held: false, ofCloud: false });
    const refreshed = await waitForDevice(
      async () => ({
        error: (
          (await (
            await fetch(`${ACCOUNT_ORIGIN}/api/auth/oauth2/token`, {
              method: "POST",
              body: new URLSearchParams({
                grant_type: "refresh_token",
                client_id: "zotlit-obsidian",
                refresh_token: refreshToken,
              }),
            })
          ).json()) as { error?: string }
        ).error,
      }),
      {
        ready: (answer) => answer.error === "invalid_grant",
        what: "the cloud to refuse the refresh token of the signed-out session",
      },
    );
    expect(refreshed.error).toBe("invalid_grant");
    await waitForDevice(() => rowText(m.settings_account_name()), {
      ready: (text) =>
        text.includes(m.settings_account_sign_in_desc()) &&
        !text.includes(m.settings_account_sign_out_pending()),
      what: "the Account group to drop the pending line once the cloud confirms the sign-out",
    });
    expectHandBack(await pageOpenings());
    await capture("signed-out");

    await press(m.settings_account_name(), m.settings_account_sign_in_action());
    await customTabOnTop("the next sign-in page to open in the in-app browser");
    const nextSignInPage = await chromePage();
    expect(nextSignInPage.heading).toBe("Sign in to ZotLit");
    expect(nextSignInPage.fields).toContain("Email");
    await capture("next-sign-in-asks-again");
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await waitForDevice(topActivity, {
      ready: (top) => top === OBSIDIAN,
      what: "Obsidian to come back after the in-app browser is closed by hand",
    });
    await adb(["logcat", "-c"]);
    await signInDialog(
      (state) => state === "waiting",
      "the Sign-in dialog to offer a sign-in with a code above the settings",
    );
    await capture("dialog-waiting");
    await pressInDialog(m.account_sign_in_use_code_action());
    const codeDialog = await signInDialog(
      (state) => state === "code",
      "the Sign-in dialog to show the sign-in code and its address",
    );
    const shownCode = codeDialog.code;
    expect(shownCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(codeDialog.text).toContain(
      m.account_sign_in_code_desc({ address: `${ACCOUNT_ORIGIN}/device` }),
    );
    await capture("code-shown");
    await pressInDialog(m.account_sign_in_code_open_action());
    await customTabOnTop("the code page to open in the in-app browser");
    expect(await pageOpenings()).toEqual([
      "account page sent by Obsidian",
      "in-app browser",
    ]);
    await adb(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await obsidianOnTopWithoutTab(
      "the code page closed by hand to leave the task",
    );
    await adb(["logcat", "-c"]);
    await pressInDialog(m.account_sign_in_code_open_action());
    await customTabOnTop(
      "the code page to open again in the in-app browser after Back",
    );
    const codePage = await chromePage();
    expect(codePage.address).toBe(
      `${ACCOUNT_ORIGIN}/device?user_code=${shownCode.replace("-", "")}`,
    );
    expect(codePage.fields).toContain("Email");
    await signInInChrome();
    expect(
      await waitForDevice(
        () =>
          inChrome(
            ({ document }) =>
              document.querySelector<HTMLInputElement>("input[name=code]")
                ?.value ?? "",
            undefined,
          ),
        {
          ready: (code) => code !== "",
          what: "the code page to show the code after the sign-in",
        },
      ),
    ).toBe(shownCode.replace("-", ""));
    await pressInChrome("Continue");
    await capture("code-allow");
    await pressInChrome("Allow");
    await obsidianOnTopWithoutTab(
      "the in-app browser to close by itself after the code is allowed",
      30_000,
    );
    expect(await pageOpenings()).toEqual([
      "account page sent by Obsidian",
      "in-app browser",
      "close of the in-app browser",
    ]);
    await rowShows(
      m.settings_account_name(),
      EMAIL,
      "the Account group to show the account after the code sign-in",
    );
    await signInDialog(
      (state) => state === "closed",
      "the Sign-in dialog to close itself after the code sign-in",
    );
    expect(await sessionRecord()).toEqual({ held: true, ofCloud: true });
    await capture("signed-in-with-code");
  });
});
