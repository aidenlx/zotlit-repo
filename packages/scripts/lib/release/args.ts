import { parseArgs } from "node:util";

import { BUMP_KINDS, STABLE_ONLY_BUMPS } from "./bump.ts";
import type { Product } from "./lines.ts";
import { RELEASE_BASES } from "./prepare.ts";

interface ReleaseOption {
  type: "string" | "boolean";
  short?: string;
  default?: string | boolean;
  value?: string;
  help: string;
}

const BUMP = "<bump|version>";

const OPTIONS = {
  obsidian: { type: "string", value: BUMP, help: "ZotLit" },
  zotero: { type: "string", value: BUMP, help: "the Zotero add-on" },
  reader: { type: "string", value: BUMP, help: "the Reader" },
  resources: { type: "string", value: BUMP, help: "the Resource Pack" },
  base: {
    type: "string",
    value: RELEASE_BASES.join("|"),
    default: "next",
    help: "the branch that the Release PR targets",
  },
  "phone-report": {
    type: "string",
    value: "<dir>",
    help: "the folder of the phone pass reports that a ZotLit release needs",
  },
  "dry-run": {
    type: "boolean",
    default: false,
    help: "stop after the local commit; the PR body is in .scratch/release-pr.md",
  },
  help: { type: "boolean", short: "h", help: "print this help" },
} as const satisfies Record<Product, ReleaseOption> &
  Record<string, ReleaseOption>;

export const RELEASE_EXAMPLES = [
  ["--obsidian prerelease --zotero prerelease", "the next beta"],
  ["--obsidian 2.3.0-beta.0 --zotero 2.3.0-beta.0", "an explicit version"],
  ["--obsidian minor --zotero minor", "a stable release"],
  ["--reader prerelease", "the next Reader beta"],
  ["--resources prerelease", "the next Resource Pack beta"],
  [
    "--obsidian prerelease --resources prerelease",
    "a ZotLit beta with a new pack",
  ],
] as const;

function columns(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows
    .map(([left, right]) => `  ${left.padEnd(width)}  ${right}`)
    .join("\n");
}

const optionRows = Object.entries<ReleaseOption>(OPTIONS).map(
  ([name, option]): [string, string] => [
    `${option.short ? `-${option.short}, ` : ""}--${name}${option.value ? ` ${option.value}` : ""}`,
    `${option.help}${option.default === undefined ? "" : ` (default: ${option.default})`}`,
  ],
);

export const RELEASE_USAGE = `Usage: pnpm release [options]

Bump the named apps, commit on a local release branch, push it and open the
Release PR. With no app named, the script asks for each.

Options:
${columns(optionRows)}

${BUMP} is a version greater than the current one, or a bump:
${BUMP_KINDS.join(", ")}.
A current pre-release version does not offer ${STABLE_ONLY_BUMPS.join(" and ")}.

Examples:
${columns(RELEASE_EXAMPLES.map(([args, gives]) => [`pnpm release ${args}`, gives]))}

When a step before the push fails, the script deletes its release branch and
returns to the base. When the push or the pull request fails, the error prints
the commands that finish the release and the commands that start it again.`;

export function parseReleaseArgs(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS }).values;
}
