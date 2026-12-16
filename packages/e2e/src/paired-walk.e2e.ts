import { beforeAll, describe, expect, it } from "vitest";

import { obRun } from "./obsidian-cli.ts";
import {
  authorizationFixture,
  debuggerPort,
  registerPairedRun,
  restorePairedFixture,
  serverID,
  vaultId,
} from "./paired-run-fixture.ts";
import { WALK_ASK_PERMISSION_ENV, WALK_ENV } from "./walk/walk-mode.ts";
import { clearSavedPermission } from "./walk/zotero-permission.ts";

describe.skipIf(!vaultId || !process.env[WALK_ENV])("Paired walk", () => {
  registerPairedRun();

  beforeAll(async () => {
    const askPermission = process.env[WALK_ASK_PERMISSION_ENV] === "1";
    await restorePairedFixture({ prepareAuthorization: !askPermission });
    if (askPermission)
      await clearSavedPermission({
        rdp: authorizationFixture!.rdp,
        vaultId: vaultId!,
        serverID,
      });
    // The walk records the display, where Zotero starts in front of Obsidian.
    await obRun(vaultId!, ({ page }) => page.activateMainWindow());
  }, 120000);

  it("starts the Fixture vault and Paired Zotero for a walk", () => {
    expect(debuggerPort).toBeGreaterThan(0);
  });
});
