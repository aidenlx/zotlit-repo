import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_ZOTERO_VERSION, getZoteroBinary } from "./paired-zotero.ts";
import { quitZotero, writePristineDatabase } from "./pristine.ts";

import { launchZotero } from "#zotero-profile";

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

let workDir: string;
let started: number[] = [];

afterEach(async () => {
  for (const pid of started) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  started = [];
  await rm(workDir, { recursive: true, force: true });
});

describe("quitZotero", () => {
  it.skipIf(process.platform === "win32")(
    "ends the Zotero process that a launcher script starts without exec, as the Linux launcher does",
    async () => {
      workDir = await mkdtemp(join(tmpdir(), "zotlit-quit-"));
      const applicationDir = join(workDir, "app");
      const launcher = getZoteroBinary(applicationDir);
      const binary = join(dirname(launcher), "zotero-bin");
      const pidPipe = join(workDir, "zotero-bin.pid");
      execFileSync("mkfifo", [pidPipe]);
      await mkdir(dirname(launcher), { recursive: true });
      await writeFile(launcher, `#!/bin/bash\n"${binary}" "$@"\n`);
      await writeFile(
        binary,
        `#!/bin/bash\necho $$ > "${pidPipe}"\nexec sleep 300\n`,
      );
      await chmod(launcher, 0o755);
      await chmod(binary, 0o755);

      const zotero = launchZotero({
        binaryPath: launcher,
        profileDir: workDir,
        dataDir: workDir,
        detached: true,
      });
      const zoteroBin = Number(await readFile(pidPipe, "utf8"));
      started = [zotero.pid!, zoteroBin];
      expect(isAlive(zoteroBin)).toBe(true);

      await quitZotero(zotero);

      expect(isAlive(zoteroBin)).toBe(false);
    },
  );
});

describe("the pristine template", () => {
  it("comes from the Zotero release that the Paired Zotero runs", async () => {
    workDir = await mkdtemp(join(tmpdir(), "zotlit-pristine-"));
    const databasePath = join(workDir, "zotero.sqlite");
    await writePristineDatabase(databasePath);
    using db = new DatabaseSync(databasePath, { readOnly: true });
    const { value } = db
      .prepare(
        "select value from settings where setting = 'client' and key = 'lastVersion'",
      )
      .get() as { value: string };

    expect(
      value,
      `The pristine template comes from Zotero ${value}, and DEFAULT_ZOTERO_VERSION is ${DEFAULT_ZOTERO_VERSION}.` +
        " Run 'pnpm fixture harvest' after you raise DEFAULT_ZOTERO_VERSION, and align PRISTINE_SCHEMA_VERSIONS and SUPPORTED_SCHEMA_VERSIONS with that release.",
    ).toBe(DEFAULT_ZOTERO_VERSION);
  });
});
