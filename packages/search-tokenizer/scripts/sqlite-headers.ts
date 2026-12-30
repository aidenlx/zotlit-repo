import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import { pinnedFile } from "@zotlit/config/pinned-file";

import toolchain from "#toolchain" with { type: "json" };

export async function unpackSqliteHeaders(folder: string): Promise<void> {
  const { amalgamation } = toolchain.sqlite;
  const root = basename(amalgamation.url, ".tar.gz");
  execFileSync(
    "tar",
    [
      "-xzf",
      "-",
      "--strip-components=1",
      `${root}/sqlite3.h`,
      `${root}/sqlite3ext.h`,
    ],
    {
      cwd: folder,
      input: await readFile(await pinnedFile(amalgamation)),
      stdio: ["pipe", "ignore", "pipe"],
    },
  );
}
