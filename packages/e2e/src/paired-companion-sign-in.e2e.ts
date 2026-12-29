import { DateTime } from "effect";
import { describe, expect, it } from "vitest";

import { storageOrigins } from "@zotlit/cloud-contract/lines";
import { answerCode, startCloud } from "@zotlit/cloud-testing";

import { companionLabel, recordZoteroLinks } from "./companion-journey.ts";
import {
  authorizationFixture,
  baseUrl,
  debuggerPort,
  registerPairedRun,
  vaultId,
} from "./paired-run-fixture.ts";
import { zoteroClick, zoteroSees } from "./walk/zotero.ts";

const RESEARCHER = {
  email: "ada@example.edu",
  name: "Ada",
  password: "a long test password",
};

describe.skipIf(!baseUrl || debuggerPort === null || debuggerPort === 0)(
  "the Zotero Companion",
  () => {
    registerPairedRun();

    it("signs in to ZotLit Cloud with a code from the settings of Zotero, and gives Zotero a file store that it can sync with", async () => {
      const { rdp } = authorizationFixture!;
      await using stack = new AsyncDisposableStack();
      const browser = stack.use(
        await recordZoteroLinks(rdp, ["http", "https"]),
      );
      const cloud = stack.use(
        await startCloud({
          atDevelopmentOrigins: true,
          codeIntervalSeconds: 1,
        }),
      );
      await cloud.createAccount({
        ...RESEARCHER,
        planUntil: DateTime.makeUnsafe("2099-06-15T12:00:00Z"),
      });
      const fileSync = () =>
        rdp.json(`Object.fromEntries(
        ["enabled", "protocol", "scheme", "url", "verified"].map((key) => [
          key, Zotero.Prefs.get("sync.storage." + key) ?? null,
        ]),
      )`);
      const before = await fileSync();
      stack.defer(async () => {
        await rdp.json(`(() => {
        const settings = Services.wm.getMostRecentWindow("zotero:pref");
        settings?.document.getElementById("zotlit-cloud-stop")?.doCommand();
        return true;
      })()`);
        await expect.poll(fileSync).toEqual(before);
        await rdp.json(
          `(Services.wm.getMostRecentWindow("zotero:pref")?.close(), true)`,
        );
      });

      await zoteroClick(vaultId!, { role: "menu", name: "Edit" });
      await zoteroClick(vaultId!, { role: "menuitem", name: "Settings" });
      await zoteroClick(vaultId!, { role: "option", name: "ZotLit" });
      await zoteroClick(vaultId!, {
        role: "button",
        name: await companionLabel(rdp, "zotlit-prefs-cloud-use"),
      });

      await expect.poll(browser.opened, { timeout: 10_000 }).toHaveLength(1);
      const page = new URL((await browser.opened())[0]!);
      expect(page.origin).toBe(cloud.accountOrigin);
      await answerCode(
        cloud.accountOrigin,
        page.searchParams.get("user_code")!,
        RESEARCHER,
      );

      const { protocol, host } = new URL(storageOrigins.development);
      await expect.poll(fileSync, { timeout: 20_000 }).toEqual({
        enabled: true,
        protocol: "webdav",
        scheme: protocol.replace(":", ""),
        url: host,
        verified: true,
      });
      await zoteroSees(vaultId!, { any: true, sel: "#zotlit-cloud-files" });
    }, 120_000);
  },
);
