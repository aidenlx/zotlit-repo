#!/usr/bin/env node
import type { NoticeSource } from "#notice";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { noticeErrors } from "#notice";
import { getWorkspaceRoot } from "#package-roots";

const LICENSE_TEXTS = ["LICENSE", "licences/"];

const root = await getWorkspaceRoot(import.meta.dirname);
const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
)
  .split("\0")
  .filter((file) => file !== "" && existsSync(join(root, file)));

const licenses = new Map<string, string>();
function licenseOf(file: string): string {
  const folder = file.split("/").slice(0, 2).join("/");
  let license = licenses.get(folder);
  if (license === undefined) {
    const manifest = join(root, folder, "package.json");
    const own = existsSync(manifest) ? manifest : join(root, "package.json");
    license = (JSON.parse(readFileSync(own, "utf8")) as { license?: string })
      .license;
    license ??= "AGPL-3.0-or-later";
    licenses.set(folder, license);
  }
  return license;
}

const sources: NoticeSource[] = [];
for (const path of files) {
  if (!lstatSync(join(root, path)).isFile()) continue;
  if (
    LICENSE_TEXTS.some((entry) =>
      entry.endsWith("/") ? path.startsWith(entry) : path === entry,
    )
  )
    continue;
  const bytes = readFileSync(join(root, path));
  if (bytes.includes(0)) continue;
  sources.push({
    path,
    text: bytes.toString("utf8"),
    license: licenseOf(path),
  });
}

const { attributions, errors } = noticeErrors(
  readFileSync(join(root, "NOTICE"), "utf8"),
  files,
  sources,
);
if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `check-notice: ${sources.length} files checked, and NOTICE covers their ${attributions} third-party attributions.`,
  );
