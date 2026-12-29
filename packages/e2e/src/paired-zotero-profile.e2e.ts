import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { installLinkRecorder } from "./link-recorder.ts";
import { baseUrl, vaultId } from "./paired-run-fixture.ts";
import { openZoteroRdp } from "./paired-zotero.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";

const LAST_PAGE = "https://zotlit.test/after-start";

describe.skipIf(!baseUrl)("a new Zotero profile", () => {
  registerRunVaultGuard(() => vaultId!, {
    leftovers: false,
    restore: "nothing",
  });

  it("starts with no page in the browser and no upgrade banner", async () => {
    const root = await getWorkspaceRoot(import.meta.dirname);
    const dir = await mkdtemp(join(tmpdir(), "zotlit-browser-"));
    const browser = await installLinkRecorder({
      dataHome: dir,
      configHome: dir,
      schemes: ["http", "https"],
    });
    await using stack = new AsyncDisposableStack();
    stack.defer(() => rm(dir, { recursive: true, force: true }));

    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["packages/scripts/scripts/zotero-profile.ts", "open", "e2e-start"],
      {
        cwd: root,
        env: { ...process.env, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir },
      },
    );
    const { pid, debuggerPort } = JSON.parse(stdout) as {
      pid: number;
      debuggerPort: number;
    };
    stack.defer(() => void process.kill(pid));
    using rdp = await openZoteroRdp(debuggerPort);

    const banner = await rdp.json<string>(`(async () => {
      // Zotero opens its start page 400 ms after the library pane loads.
      await Zotero.Promise.delay(2000);
      Zotero.launchURL(${JSON.stringify(LAST_PAGE)});
      return Zotero.getMainWindow().document
        .getElementById("post-upgrade-container").getAttribute("collapsed");
    })()`);

    await expect.poll(browser.opened).toContain(LAST_PAGE);
    expect(await browser.opened()).toEqual([LAST_PAGE]);
    expect(banner).toBe("true");
  }, 180_000);
});
