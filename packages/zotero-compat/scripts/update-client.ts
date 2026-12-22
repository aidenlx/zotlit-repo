#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { portsToCompare } from "./client-places.ts";

const UTILITIES = "chrome/content/zotero/xpcom/utilities";

const root = resolve(import.meta.dirname, "../../..");
const provenance = join(
  root,
  "packages/zotero-compat/zotero-client/provenance.json",
);

const { ref } = await yargs(hideBin(process.argv))
  .scriptName("pnpm --filter @zotlit/zotero-compat update-client")
  .command(
    "$0 <ref>",
    "Vendor the client files at a commit of zotero/zotero, regenerate the client data, list the ports to compare and run the tests.",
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

const run = (command: string, args: readonly string[]): void => {
  execFileSync(command, args, { cwd: root, stdio: "inherit" });
};

const vendoredCommit = (): string =>
  (JSON.parse(readFileSync(provenance, "utf8")) as { commit: string }).commit;

/** The SHA of each blob and submodule of a commit, by path. */
function treeOf(repository: string, commit: string): Map<string, string> {
  const [truncated, ...entries] = execFileSync(
    "gh",
    [
      "api",
      `repos/${repository}/git/trees/${commit}?recursive=1`,
      "--jq",
      '.truncated, (.tree[] | select(.type != "tree") | "\\(.sha) \\(.path)")',
    ],
    { cwd: root, encoding: "utf8" },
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

/** The paths of zotero/zotero whose content differs between two commits, with the files of the utilities submodule under its path. */
function changedPaths(before: string, after: string): string[] {
  if (before === after) return [];
  const from = treeOf("zotero/zotero", before);
  const to = treeOf("zotero/zotero", after);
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
      treeOf("zotero/utilities", fromUtilities),
      treeOf("zotero/utilities", toUtilities),
    ).map((file) => `${UTILITIES}/${file}`),
  ];
}

const before = vendoredCommit();
run("node", [
  "packages/scripts/scripts/vendor-upstream.ts",
  "zotero-client",
  ref,
]);
const after = vendoredCommit();
run("pnpm", ["--filter", "@zotlit/zotero-compat", "generate:client-data"]);

const ports = portsToCompare(changedPaths(before, after));
console.log(
  ports.length === 0
    ? `No client place of src/provenance.ts changed between ${before} and ${after}.`
    : [
        `Compare each port with its client places at ${after}, then update its row in src/provenance.ts and the commits in AGENTS.md:`,
        ...ports.map(({ port, paths }) => `  ${port}: ${paths.join(", ")}`),
      ].join("\n"),
);

try {
  run("pnpm", [
    "exec",
    "turbo",
    "run",
    "test",
    "--filter=@zotlit/zotero-compat",
    "--filter=@zotlit/db",
  ]);
} catch {
  console.error(
    "A case that now fails is a change of the client: change the port and keep the case, or add a row to src/known-differences.ts with the maintainer's acceptance.",
  );
  process.exit(1);
}
