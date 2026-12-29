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

    it("signs in to ZotLit Cloud with a code from the settings of Zotero, gives Zotero a file store that it can sync with, and puts the file sync settings back when the user stops", async () => {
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
      stack.defer(() =>
        rdp.json(
          `(Services.wm.getMostRecentWindow("zotero:pref")?.close(), true)`,
        ),
      );
      const clickButton = async (message: `zotlit-${string}`) =>
        zoteroClick(vaultId!, {
          role: "button",
          name: await companionLabel(rdp, message),
        });

      await zoteroClick(vaultId!, { role: "menu", name: "Edit" });
      await zoteroClick(vaultId!, { role: "menuitem", name: "Settings" });
      await zoteroClick(vaultId!, { role: "option", name: "ZotLit" });
      await clickButton("zotlit-pane-sync-setup");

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

      await zoteroClick(vaultId!, {
        any: true,
        sel: "#zotlit-pane-cloud summary",
      });
      await clickButton("zotlit-pane-sync-stop");
      await clickButton("zotlit-pane-stop-confirm");
      await expect.poll(fileSync, { timeout: 10_000 }).toEqual(before);
      await zoteroSees(vaultId!, {
        role: "button",
        name: await companionLabel(rdp, "zotlit-pane-sync-setup"),
      });
    }, 120_000);
  },
);
