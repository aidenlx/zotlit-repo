import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { describe, expect, it } from "vitest";

import { DESKTOP_DIR_ENV } from "@zotlit/config/memory-gate";

const SCRIPT = join(import.meta.dirname, "../scripts/obsidian-vault.ts");

async function runningObsidian(open: boolean) {
  const home = await mkdtemp(join(tmpdir(), "zt-off-"));
  const env = {
    ...process.env,
    CLAUDECODE: "1",
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_RUNTIME_DIR: home,
    [DESKTOP_DIR_ENV]: join(home, "slot"),
  };
  const vault = join(home, "vault");
  const registry = join(
    home,
    process.platform === "darwin" ? "Library/Application Support" : ".config",
    "obsidian/obsidian.json",
  );
  await mkdir(join(vault, ".obsidian"), { recursive: true });
  await mkdir(dirname(registry), { recursive: true });
  await mkdir(join(home, "slot"));
  const listed = JSON.stringify({
    vaults: { aaaa: { path: vault, ts: 1, open } },
  });
  await writeFile(registry, listed);
  let calls = 0;
  const app = createServer((socket) => {
    calls++;
    socket.destroy();
  }).listen(join(home, ".obsidian-cli.sock"));
  await once(app, "listening");
  return {
    vault,
    listed,
    calls: () => calls,
    registry: () => readFile(registry, "utf8"),
    slot: () => readdir(join(home, "slot")),
    async removeOffline() {
      const child = spawn(
        process.execPath,
        [SCRIPT, "remove", "--offline", vault],
        { env, stdio: ["ignore", "ignore", "pipe"] },
      );
      const [output] = await Promise.all([
        text(child.stderr),
        once(child, "close"),
      ]);
      return { code: child.exitCode, output };
    },
    async [Symbol.asyncDispose]() {
      app.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}

describe.skipIf(process.platform === "win32")(
  "obsidian-vault remove --offline",
  { timeout: 60_000 },
  () => {
    it("lets an agent delete an open vault with no call to Obsidian, and again when the folder is gone", async () => {
      await using obsidian = await runningObsidian(true);

      const first = await obsidian.removeOffline();
      expect(first.code).toBe(0);
      expect(first.output).toContain("Close the window");
      await expect(access(obsidian.vault)).rejects.toThrow("ENOENT");

      expect((await obsidian.removeOffline()).code).toBe(0);
      expect(await obsidian.registry()).toBe(obsidian.listed);
      expect(obsidian.calls()).toBe(0);
      expect(await obsidian.slot()).toEqual([]);
    });

    it("asks for no window to close when the vault is closed", async () => {
      await using obsidian = await runningObsidian(false);

      const { code, output } = await obsidian.removeOffline();
      expect(code).toBe(0);
      expect(output).toContain("forgets vault aaaa at its next start");
      expect(output).not.toContain("Close the window");
    });
  },
);
