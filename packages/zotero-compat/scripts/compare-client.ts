#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { CLIENT_COMMIT } from "./client-commit.ts";
import { portsToCompare } from "./client-places.ts";

const UTILITIES = "chrome/content/zotero/xpcom/utilities";

const { ref } = await yargs(hideBin(process.argv))
  .scriptName("pnpm --filter @zotlit/zotero-compat compare-client")
  .command(
    "$0 <ref>",
    "List the ports whose client places changed between the commit of @zotlit/zotero-data and another commit of zotero/zotero.",
  )
  .positional("ref", {
    type: "string",
    demandOption: true,
    describe: "the commit, branch or tag",
  })
  .fail((message, _error, parser) => {
    parser.showHelp();
    console.error(`\n${message}`);
    process.exit(2);
  })
  .strict()
  .version(false)
  .parse();

function shaByPath(repository: string, commit: string): Map<string, string> {
  const [truncated, ...entries] = execFileSync(
    "gh",
    [
      "api",
      `repos/${repository}/git/trees/${commit}?recursive=1`,
      "--jq",
      '.truncated, (.tree[] | select(.type != "tree") | "\\(.sha) \\(.path)")',
    ],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
  if (truncated !== "false") {
    throw new Error(`GitHub truncated the tree of ${repository} at ${commit}.`);
  }
  return new Map(
    entries.map((entry) => {
      const space = entry.indexOf(" ");
      return [entry.slice(space + 1), entry.slice(0, space)];
    }),
  );
}

function changedBetween(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (path) => before.get(path) !== after.get(path),
  );
}

function changedPathsWithUtilities(
  from: ReadonlyMap<string, string>,
  to: ReadonlyMap<string, string>,
): string[] {
  const changed = changedBetween(from, to);
  const fromUtilities = from.get(UTILITIES);
  const toUtilities = to.get(UTILITIES);
  if (fromUtilities === toUtilities) return changed;
  if (fromUtilities === undefined || toUtilities === undefined) {
    throw new Error(`${UTILITIES} is not a submodule at both commits.`);
  }
  return [
    ...changed,
    ...changedBetween(
      shaByPath("zotero/utilities", fromUtilities),
      shaByPath("zotero/utilities", toUtilities),
    ).map((file) => `${UTILITIES}/${file}`),
  ];
}

const after = execFileSync(
  "gh",
  ["api", `repos/zotero/zotero/commits/${ref}`, "--jq", ".sha"],
  { encoding: "utf8" },
).trim();
const from = shaByPath("zotero/zotero", CLIENT_COMMIT);
const to = shaByPath("zotero/zotero", after);

const ports = portsToCompare(changedPathsWithUtilities(from, to));
console.log(
  `${
    ports.length === 0
      ? `No client place of src/provenance.ts changed between ${CLIENT_COMMIT} and ${after}.`
      : [
          `These ports have a client place that changed between ${CLIENT_COMMIT} and ${after}:`,
          ...ports.map(({ port, paths }) => `  ${port}: ${paths.join(", ")}`),
        ].join("\n")
  }

To update:
1. In UPSTREAM_PACKAGES of @zotlit/scripts, give zotero-data the commit ${after} of zotero/zotero and ${to.get(UTILITIES)} of zotero/utilities. Then publish and install it, as the --help of pack-upstream tells.
2. Run pnpm exec turbo run generate:client-data --filter=@zotlit/zotero-compat, then the tests of @zotlit/zotero-compat and @zotlit/db. A case that fails is a change of the client: change the port and keep the case, or add a row to src/known-differences.ts with the maintainer's acceptance.
3. Compare each port above with its client places. Update its row in src/provenance.ts, and the commits in AGENTS.md.`,
);
