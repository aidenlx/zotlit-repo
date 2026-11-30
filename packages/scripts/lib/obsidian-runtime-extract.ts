import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { getWorkspaceRoot } from "./package-roots.ts";

export const runAsarExtractScript = async (
  script: "probe-version.mjs" | "extract.mjs",
  archive: string,
) => {
  const skill = join(
    await getWorkspaceRoot(import.meta.dirname),
    ".agents",
    "skills",
    "obsidian-asar-extract",
  );
  return await promisify(execFile)(process.execPath, [
    join(skill, script),
    "--asar",
    archive,
  ]);
};
