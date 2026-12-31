import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface ImageVersions {
  platform: string;
  pnpm: string;
  obsidian: string;
  zotero: string;
  /** The SHA-256 of the Better BibTeX XPI. */
  betterBibtex: string;
}

const IMAGE_FILES = [
  "Dockerfile",
  "entry.sh",
  "zotero-first-start.ts",
  "../../scripts/lib/zotero-profile.ts",
  "../../scripts/lib/errno.ts",
];

export function runImageTag(context: string, versions: ImageVersions): string {
  const inputs = [
    versions.platform,
    versions.pnpm,
    versions.obsidian,
    versions.zotero,
    versions.betterBibtex,
    ...IMAGE_FILES.map((file) => readFileSync(join(context, file), "utf8")),
  ];
  const hash = createHash("sha256")
    .update(JSON.stringify(inputs))
    .digest("hex");
  return `zotlit-e2e:${hash.slice(0, 16)}`;
}
