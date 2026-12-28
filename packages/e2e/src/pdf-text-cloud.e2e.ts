import { DateTime } from "effect";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import {
  CLOUD_ORIGINS_KEY,
  SESSION_SECRET_KEY,
} from "@zotlit/account/obsidian/storage.ts";
import { answerCode, startCloud } from "@zotlit/cloud-testing";
import { ATTACHMENTS } from "@zotlit/scripts/fixture";

import { e2eFixture } from "./e2e-run-fixture.ts";
import { openProfilesSettings } from "./e2e-run-helpers.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import * as walk from "./walk/walk.ts";

const RESEARCHER = {
  email: "ada@example.edu",
  name: "Ada",
  password: "a long test password",
};
const ZOTERO_USER = 4242;
const MY_PDFS = ATTACHMENTS.filter(
  ({ libraryID, contentType }) =>
    libraryID === 1 && contentType === "application/pdf",
).map(({ key }) => key);

const setZoteroUser = (userID: number | null) => {
  using sqlite = new DatabaseSync(e2eFixture.databasePath);
  sqlite.exec(
    userID === null
      ? "delete from settings where setting = 'account' and key = 'userID'"
      : `replace into settings (setting, key, value) values ('account', 'userID', ${userID})`,
  );
};

const reloadPlugin = () =>
  obRun(
    run.vaultId,
    async ({ app }) => {
      await app.plugins.disablePlugin("zotlit");
      await app.plugins.enablePlugin("zotlit");
    },
    undefined,
    { timeoutMs: 120_000 },
  );

const pressSwitch = () =>
  obRun(
    run.vaultId,
    ({ page }, { name }) => {
      page.press(
        page
          .settingRow(name)
          ?.querySelector<HTMLElement>(".checkbox-container"),
        "the switch that sends the text of PDFs",
      );
    },
    { name: run.m.settings_search_sync_pdf_text_name() },
  );

const syncState = (tag: string, what: string) =>
  obRunUntil(
    run.vaultId,
    async ({ zotlit }) => {
      const { bridge, pdfTextSync } = zotlit.services;
      return await bridge.runPromise(pdfTextSync.state);
    },
    undefined,
    { ready: ({ _tag }) => _tag === tag, tries: 120, what },
  );

describe("PDF text in ZotLit Cloud", () => {
  registerEndToEndRunHooks();

  it("sends the text of the PDFs after the person signs in and turns the switch on, sends no text again after a restart, and deletes the text when the person turns the switch off", async () => {
    const { m } = run;
    await using cloud = await startCloud({ codeIntervalSeconds: 1 });
    const researcher = await cloud.createAccount({
      ...RESEARCHER,
      planUntil: DateTime.makeUnsafe("2100-06-15T12:00:00Z"),
    });
    cloud.setLibrary(researcher.id, {
      userId: ZOTERO_USER,
      version: 1,
      items: MY_PDFS.length,
      initialCopy: "ready",
      pdfAttachmentKeys: MY_PDFS,
    });
    const requestsOf = (path: string) =>
      cloud.apiRequests().filter((request) => request.includes(path));

    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      setZoteroUser(null);
      await obRun(
        run.vaultId,
        ({ app }, { originsKey, sessionKey }) => {
          app.setting.close();
          const secret = app.loadLocalStorage(sessionKey);
          if (typeof secret === "string")
            app.secretStorage.setSecret(secret, "");
          app.saveLocalStorage(sessionKey, null);
          app.saveLocalStorage(originsKey, null);
        },
        { originsKey: CLOUD_ORIGINS_KEY, sessionKey: SESSION_SECRET_KEY },
      );
      await reloadPlugin();
    });
    setZoteroUser(ZOTERO_USER);
    await obRun(
      run.vaultId,
      ({ app, zotlit }, { key, origins }) => {
        const { bridge, settings } = zotlit.services;
        app.saveLocalStorage(key, origins);
        bridge.runSync(settings.update({ "search.read-pdfs": true }));
      },
      {
        key: CLOUD_ORIGINS_KEY,
        origins: {
          accountOrigin: cloud.accountOrigin,
          apiOrigin: cloud.apiOrigin,
        },
      },
    );
    await reloadPlugin();
    const searchable = await obRunUntil(
      run.vaultId,
      ({ zotlit }) => {
        const { bridge, pdfTextReading } = zotlit.services;
        return new Promise<number | null>((resolve) => {
          const stop = bridge.subscribe(pdfTextReading.changes, (pdfs) => {
            resolve(
              pdfs?._tag === "On" && pdfs.unread + pdfs.unindexed === 0
                ? pdfs.searchable
                : null,
            );
            queueMicrotask(() => stop());
          });
        });
      },
      undefined,
      {
        ready: (count) => count !== null && count > 0,
        tries: 240,
        what: "ZotLit to read the PDFs",
      },
    );

    await obRun(run.vaultId, ({ app }) => {
      app.vault.setConfig("settingsPopoutWindow", false);
      app.setting.open();
      app.setting.openTabById("zotlit");
      window.open = () => null;
    });
    await walk.click(run.vaultId, {
      role: "button",
      name: m.settings_account_sign_in_action(),
    });
    await obRun(
      run.vaultId,
      async ({ page }, { label }) => {
        const button = await page.until(`${label} in the sign-in dialog`, () =>
          Array.from(
            document.querySelectorAll<HTMLElement>(
              "[data-zotlit-sign-in] button",
            ),
          ).find(({ textContent }) => textContent === label),
        );
        page.press(button, label);
      },
      { label: m.account_sign_in_use_code_action() },
    );
    const code = await obRunUntil(
      run.vaultId,
      () =>
        /[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(
          document.querySelector("[data-zotlit-sign-in]")?.textContent ?? "",
        )?.[0] ?? null,
      undefined,
      { ready: (shown) => shown !== null, what: "the code of the sign-in" },
    );
    await answerCode(cloud.accountOrigin, code!, RESEARCHER);
    await obRunUntil(
      run.vaultId,
      async ({ zotlit }) => {
        const { bridge, pdfTextSync } = zotlit.services;
        return await bridge.runPromise(pdfTextSync.signedIn);
      },
      undefined,
      { ready: Boolean, tries: 60, what: "the vault to be signed in" },
    );
    await openProfilesSettings(run.vaultId, "settings_page_zotero");
    await walk.sees(
      run.vaultId,
      { any: true, textIncludes: m.settings_search_sync_pdf_text_off() },
      30_000,
    );
    expect(requestsOf("pdf_text")).toEqual([]);

    await pressSwitch();
    const ready = await syncState("Ready", "each text to be in ZotLit Cloud");
    expect(ready).toMatchObject({ notKept: 0 });
    expect(ready).toHaveProperty("inCloud", searchable);
    const uploads = requestsOf("pdf_text_records").length;
    expect(uploads).toBeGreaterThan(0);

    await reloadPlugin();
    await syncState("Ready", "the sync to go on after a restart");
    expect(requestsOf("pdf_text_records")).toHaveLength(uploads);

    await openProfilesSettings(run.vaultId, "settings_page_zotero");
    await pressSwitch();
    await walk.click(run.vaultId, {
      role: "button",
      name: m.modal_delete_cloud_pdf_text_action(),
    });
    await syncState("Off", "ZotLit Cloud to delete the texts");
    expect(cloud.apiRequests().at(-1)).toBe("DELETE /v1/pdf_text");
  }, 300_000);
});
