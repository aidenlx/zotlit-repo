import { parseArgs } from "node:util";

export const RELEASE_USAGE = `Usage: pnpm release [--<app> <bump or version>]... [--base next|stable] [--dry-run]

Bump the named apps, commit on a local release branch, push it and open the
Release PR. With no app named, the script asks for each.

Options:
  --obsidian <bump|version>   ZotLit
  --zotero <bump|version>     the Zotero add-on
  --reader <bump|version>     the Reader
  --resources <bump|version>  the Resource Pack
      A bump that the current version offers (prerelease, minor, …) or an
      explicit version.
  --base next|stable          the branch that the Release PR targets (default: next)
  --dry-run                   stop after the local commit and write the PR body
                              to .scratch/release-pr.md (default: false)
  -h, --help                  print this help

Examples:
  pnpm release --obsidian prerelease --zotero prerelease      the next beta
  pnpm release --obsidian 2.3.0-beta.0 --zotero 2.3.0-beta.0  an explicit version
  pnpm release --obsidian minor --zotero minor                a stable release
  pnpm release --reader prerelease                            the next Reader beta
  pnpm release --resources prerelease                         the next Resource Pack beta
  pnpm release --obsidian prerelease --resources prerelease   a ZotLit beta with a new pack`;

export function parseReleaseArgs(args: readonly string[]) {
  return parseArgs({
    args: [...args],
    options: {
      obsidian: { type: "string" },
      zotero: { type: "string" },
      reader: { type: "string" },
      resources: { type: "string" },
      base: { type: "string", default: "next" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  }).values;
}
