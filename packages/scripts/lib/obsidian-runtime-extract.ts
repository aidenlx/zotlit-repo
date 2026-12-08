import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { getWorkspaceRoot } from "./package-roots.ts";

export const runAsarExtractScript = async (
  script: "probe-version.mjs" | "extract.mjs",
  archive: string,
) => {
  const scripts = join(
    await getWorkspaceRoot(import.meta.dirname),
    "packages",
    "scripts",
    "scripts",
    "obsidian-asar",
  );
  return await promisify(execFile)(process.execPath, [
    join(scripts, script),
    "--asar",
    archive,
  ]);
};
