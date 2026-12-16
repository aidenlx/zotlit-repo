import { beforeAll, describe, expect, it } from "vitest";

import { obRun } from "./obsidian-cli.ts";
import {
  debuggerPort,
  registerPairedRun,
  restorePairedFixture,
  vaultId,
} from "./paired-run-fixture.ts";
import { WALK_ENV } from "./walk/walk-mode.ts";

describe.skipIf(!vaultId || !process.env[WALK_ENV])("Paired walk", () => {
  registerPairedRun();

  beforeAll(async () => {
    await restorePairedFixture();
    // The walk records the display, where Zotero starts in front of Obsidian.
    await obRun(vaultId!, ({ page }) => page.activateMainWindow());
  }, 120000);

  it("starts the Fixture vault and Paired Zotero for a walk", () => {
    expect(debuggerPort).toBeGreaterThan(0);
  });
});
