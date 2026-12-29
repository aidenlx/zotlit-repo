import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { baseUrl, vaultId } from "./paired-run-fixture.ts";
import { openZoteroRdp } from "./paired-zotero.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";

const LAST_PAGE = "https://zotlit.test/after-start";

async function recordingBrowser(dir: string) {
  const opened = join(dir, "opened");
  const applications = join(dir, "applications");
  const command = join(dir, "browser.sh");
  await mkdir(applications);
  await writeFile(opened, "");
  await writeFile(command, `#!/bin/sh\necho "$1" >> "${opened}"\n`, {
    mode: 0o755,
  });
  await writeFile(
    join(applications, "browser.desktop"),
    `[Desktop Entry]\nType=Application\nName=Browser\nExec=${command} %u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;\n`,
  );
  await writeFile(
    join(dir, "mimeapps.list"),
    "[Default Applications]\nx-scheme-handler/http=browser.desktop\nx-scheme-handler/https=browser.desktop\n",
  );
  return {
    env: { XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir },
    opened: async () =>
      (await readFile(opened, "utf8")).split("\n").filter(Boolean),
  };
}

describe.skipIf(!baseUrl)("a new Zotero profile", () => {
  registerRunVaultGuard(() => vaultId!, {
    leftovers: false,
    restore: "nothing",
  });

  it("starts with no page in the browser and no upgrade banner", async () => {
    const root = await getWorkspaceRoot(import.meta.dirname);
    const dir = await mkdtemp(join(tmpdir(), "zotlit-browser-"));
    const browser = await recordingBrowser(dir);
    await using stack = new AsyncDisposableStack();
    stack.defer(() => rm(dir, { recursive: true, force: true }));

    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["packages/scripts/scripts/zotero-profile.ts", "open", "e2e-start"],
      { cwd: root, env: { ...process.env, ...browser.env } },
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
