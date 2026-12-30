#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { noticeErrors, isShippedSource } from "#notice";
import { getWorkspaceRoot } from "#package-roots";

const root = await getWorkspaceRoot(import.meta.dirname);
const sources = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
)
  .split("\0")
  .filter((path) => isShippedSource(path) && existsSync(join(root, path)))
  .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));

const { attributions, errors } = noticeErrors(
  readFileSync(join(root, "NOTICE"), "utf8"),
  sources,
);
if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `check-notice: ${sources.length} shipped files checked, and NOTICE covers their ${attributions} third-party attributions.`,
  );
