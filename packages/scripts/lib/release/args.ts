import type { Options } from "yargs";
import yargs from "yargs";

import { BUMP_KINDS, STABLE_ONLY_BUMPS } from "./bump.ts";
import type { Product } from "./lines.ts";
import { PACK_PAIRS, packRule } from "./lines.ts";
import { RELEASE_BASES } from "./prepare.ts";

const BUMP = "<bump|version>";

const APP_OPTIONS = {
  obsidian: {
    type: "string",
    requiresArg: true,
    describe: `${BUMP} of ZotLit`,
  },
  zotero: {
    type: "string",
    requiresArg: true,
    describe: `${BUMP} of the Zotero add-on`,
  },
  reader: {
    type: "string",
    requiresArg: true,
    describe: `${BUMP} of the Reader`,
  },
  resources: { type: "string", requiresArg: true, hidden: true },
  "reader-pack": { type: "string", requiresArg: true, hidden: true },
  pandoc: {
    type: "string",
    requiresArg: true,
    describe: `${BUMP} of the Pandoc Pack`,
  },
} as const satisfies Record<Product, Options>;

export const RELEASE_EXAMPLES = [
  ["--obsidian prerelease --zotero prerelease", "the next beta"],
  ["--obsidian 2.3.0-beta.0 --zotero 2.3.0-beta.0", "an explicit version"],
  ["--obsidian minor --zotero minor", "a stable release"],
  ["--reader prerelease", "the next Reader beta"],
  ["--pandoc prerelease", "the next Pandoc Pack beta"],
  [
    "--obsidian prerelease --pandoc prerelease",
    "a ZotLit beta with a new Pandoc Pack",
  ],
] as const;

export const releaseArgs = (args: readonly string[]) =>
  yargs([...args])
    .scriptName("pnpm release")
    .usage(
      `Usage: $0 [options]

Bump the named apps, commit on a local release branch, push it and open the
Release PR. With no app named, the script asks for each.`,
    )
    .options(APP_OPTIONS)
    .option("base", {
      type: "string",
      default: "next",
      requiresArg: true,
      describe: `the branch that the Release PR targets: ${RELEASE_BASES.join(" or ")}`,
    })
    .option("dry-run", {
      type: "boolean",
      default: false,
      describe:
        "stop after the local commit; the PR body is in .scratch/release-pr.md",
    })
    .example(RELEASE_EXAMPLES.map(([flags, gives]) => [`$0 ${flags}`, gives]))
    .check((flags) => {
      for (const pair of PACK_PAIRS)
        if (flags[pair.pack] !== undefined) throw new Error(packRule(pair));
      return true;
    })
    .epilogue(
      `${PACK_PAIRS.map(packRule).join("\n")}

${BUMP} is a version greater than the current one, or a bump:
${BUMP_KINDS.join(", ")}.
A current pre-release version does not offer ${STABLE_ONLY_BUMPS.join(" and ")}.

When a step before the push fails, the script deletes its release branch and
returns to the base. When the push or the pull request fails, the error prints
the commands that finish the release and the commands that start it again.`,
    )
    .alias("h", "help")
    .wrap(null)
    .parserConfiguration({ "duplicate-arguments-array": false })
    .strict()
    .demandCommand(0, 0)
    .version(false);
