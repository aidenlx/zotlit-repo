import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { join } from "node:path";

import { worktreeFiles } from "#container-launch.ts";
import { copyDigest } from "#walk/source.ts";

export async function containerCopyDigest(repo: string, copy: string) {
  const files = worktreeFiles(repo);
  await cp(repo, copy, {
    recursive: true,
    filter: (path) => path !== join(repo, ".git"),
    verbatimSymlinks: true,
  });
  const entry = readFileSync(
    new URL("../../../container/entry.sh", import.meta.url),
    "utf8",
  );
  const start = entry.indexOf("tar --extract --no-same-owner");
  const end = entry.indexOf("  mkdir /workspace/.scratch");
  if (start < 0 || end <= start)
    throw new Error("Cannot locate container source setup");
  const setup = entry.slice(entry.indexOf("\n", start), end);
  execFileSync("bash", ["-ec", setup.replace("/tmp/files", "-")], {
    cwd: copy,
    input: files,
  });
  return copyDigest(copy);
}
