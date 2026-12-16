import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { OxlintConfig } from "oxlint";

import { findWorkspaceRoot } from "./oxlint-ast.ts";

const root = findWorkspaceRoot();

/** Every Oxlint config of the repository, in each file name that Oxlint reads. */
export const oxlintConfigFiles: string[] = execFileSync(
  "git",
  [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--deduplicate",
    ":(glob)**/oxlint.config.*",
    ":(glob)**/.oxlintrc.json*",
  ],
  { cwd: root, encoding: "utf8" },
)
  .split("\n")
  .filter(Boolean);

export async function loadOxlintConfig(file: string): Promise<OxlintConfig> {
  if (!file.endsWith("oxlint.config.ts"))
    throw new Error(
      `${file}: write this config as oxlint.config.ts, which extends @zotlit/config/oxlint.`,
    );
  const { default: config } = (await import(
    pathToFileURL(join(root, file)).href
  )) as { default: OxlintConfig };
  return config;
}
