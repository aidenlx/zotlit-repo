/**
 * The phone pass (apps/obsidian/scripts/phone-search/phone-search.e2e.ts) ends each
 * report with a stamp, and pnpm release reads the reports back when it opens
 * a Release PR of ZotLit that changes search or mobile code: it puts a valid
 * report in the Release PR, and reminds the maintainer of a pass to run.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

import type { ZoneName } from "@zotlit/config/runtime-zones";
import { TEST_SUPPORT } from "@zotlit/config/runtime-zones";
import { SEARCH_TOKENIZER_FILES } from "@zotlit/search-tokenizer/source-digest.ts";

import { CONTENT_MAPPERS } from "#runtime-boundaries";
import { moduleFiles } from "#runtime-check";
import { BUILT_ROOTS } from "#shell/plugins";

/** The folder in which each run of the phone pass writes its reports, in a folder of its own. */
export const PASS_FOLDER = "apps/obsidian/.scratch/phone-search";

/** The entry of the Worker that answers search on Obsidian Mobile. */
export const PASS_WORKER = "apps/obsidian/src/worker/zotero-reads-web-root.ts";

/** The Worker roots that the Mobile build embeds, beside the renderer roots of BUILT_ROOTS. */
export const MOBILE_WORKER_ROOTS = [
  "apps/obsidian/src/worker/*.ts",
  "packages/plugin-kernel/src/worker/zotlit-floor.ts",
];

export type PassKind = "plugin" | "search";

/** Each report of the phone pass, the PHONE_MODE that writes it, and the code that it shows on a phone. */
export const PASSES = {
  plugin: {
    file: "plugin-report.md",
    mode: "plugin",
    title: "Phone pass, ZotLit steps",
    code: "the Mobile build",
  },
  search: {
    file: "report.md",
    mode: "phone",
    title: "Phone search pass",
    code: "the search Worker or the SQLite Engine",
  },
} as const satisfies Record<
  PassKind,
  { file: string; mode: string; title: string; code: string }
>;

export interface PassStamp {
  /** The full commit that the pass built. */
  readonly commit: string;
  /** The phone, or null for a pass in WebKit on the Mac. */
  readonly phone: string | null;
  /** The files that differed from the commit when the pass started: changed, staged or untracked. */
  readonly uncommitted: readonly string[];
}

const NO_PHONE = "none (WebKit on the Mac)";

export function passStamp({ commit, phone, uncommitted }: PassStamp): string {
  return [
    `Commit: ${commit}`,
    `Phone: ${phone ?? NO_PHONE}`,
    `Uncommitted: ${uncommitted.length === 0 ? "none" : uncommitted.join(", ")}`,
  ].join("\n");
}

export function readStamp(report: string): PassStamp | undefined {
  const lines = report.split("\n");
  const value = (key: string) =>
    lines
      .findLast((line) => line.startsWith(`${key}: `))
      ?.slice(key.length + 2)
      .trim();
  const commit = value("Commit");
  const phone = value("Phone");
  const uncommitted = value("Uncommitted");
  if (commit === undefined || !/^[0-9a-f]{40}$/u.test(commit)) return undefined;
  if (phone === undefined || uncommitted === undefined) return undefined;
  return {
    commit,
    phone: phone === NO_PHONE ? null : phone,
    uncommitted: uncommitted === "none" ? [] : uncommitted.split(", "),
  };
}

const lines = (text: string) => text.split("\n").filter((line) => line !== "");

/** The commit of the checkout at `root`, and the files that differ from it. */
export function checkoutState(
  root: string,
): Pick<PassStamp, "commit" | "uncommitted"> {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  return {
    commit: git("rev-parse", "HEAD").trim(),
    uncommitted: [
      ...new Set([
        ...lines(git("diff", "--name-only", "HEAD")),
        ...lines(git("ls-files", "--others", "--exclude-standard")),
      ]),
    ].toSorted(),
  };
}

const VERSION_FILE =
  /(?:^|\/)(?:package|manifest|versions)\.json$|^pnpm-lock\.yaml$/u;
const NOT_ON_THE_PHONE = ["packages/e2e/", "apps/zotero/", "packages/scripts/"];

/** Whether a change of the file counts for the phone pass: not a test, not a version file that pnpm release writes, and not in packages/e2e, apps/zotero or packages/scripts. */
export function isPassInput(file: string): boolean {
  return (
    !TEST_SUPPORT.test(file) &&
    !VERSION_FILE.test(file) &&
    !NOT_ON_THE_PHONE.some((folder) => file.startsWith(folder))
  );
}

/** The rows of the search report whose answers on the phone differ from the Mac's. */
function searchRowProblems(report: string): string[] {
  const rows = report
    .split("\n")
    .filter((line) => line.startsWith("| "))
    .slice(2)
    .map((line) => line.split(" | "));
  if (rows.length === 0) return ["it has no row"];
  return rows
    .filter(([, same]) => same !== "yes")
    .map(([items, same]) => `${items?.slice(2)} items: ${same}`);
}

const listed = (files: readonly string[]) =>
  `${files.slice(0, 5).join(", ")}${files.length > 5 ? `, and ${files.length - 5} more` : ""}`;

export interface ReportCheck {
  /** The files that changed from the commit of the report to HEAD, or undefined when that commit is not in this clone. */
  readonly changedAfter: readonly string[] | undefined;
  /** Whether the pass runs the file. */
  readonly runs: (file: string) => boolean;
}

/** Why a report does not show the code of this release on a phone. */
export function reportProblems(
  kind: PassKind,
  report: string,
  { changedAfter, runs }: ReportCheck,
): string[] {
  const stamp = readStamp(report);
  if (stamp === undefined)
    return [
      "it ends with no Commit, Phone and Uncommitted lines; run the pass again with this version of phone-search.e2e.ts",
    ];
  const { code } = PASSES[kind];
  const counts = (files: readonly string[]) =>
    files.filter((file) => isPassInput(file) && runs(file));
  const at = stamp.commit.slice(0, 9);
  const problems: string[] = [];
  if (stamp.phone === null)
    problems.push("it ran in WebKit on the Mac, not on a phone");
  const changed = changedAfter && counts(changedAfter);
  if (changed === undefined)
    problems.push(`${at}, the commit of the pass, is not in this clone`);
  else if (changed.length > 0)
    problems.push(
      `${code} changed after ${at}, the commit of the pass: ${listed(changed)}`,
    );
  const dirty = counts(stamp.uncommitted);
  if (dirty.length > 0)
    problems.push(
      `it ran with uncommitted changes in ${code}: ${listed(dirty)}`,
    );
  if (kind === "plugin" && !report.includes("\nNo problem.\n"))
    problems.push("it lists problems");
  if (kind === "search")
    problems.push(
      ...searchRowProblems(report).map(
        (row) => `not the Mac's answers: ${row}`,
      ),
    );
  return problems;
}

/** The evidence lines of the Release PR for a report that has no problem. */
export function reportEvidence(title: string, report: string): string[] {
  const stamp = readStamp(report);
  return [
    `- ${title}, at ${stamp?.commit.slice(0, 9) ?? "?"} on ${stamp?.phone ?? "?"}:`,
    "",
    ...report
      .trim()
      .split("\n")
      .map((line) => (line === "" ? "" : `  ${line}`)),
    "",
  ];
}

export interface PassReport {
  readonly path: string;
  readonly text: string;
}

export interface PassInputs {
  /** The tag of the ZotLit version that this release follows, or undefined when this clone has no such tag. */
  readonly tag: string | undefined;
  /** Whether a pass runs the file: the Mobile build for the plugin pass, the search Worker for the search pass, and the SQLite Engine for both. */
  readonly runs: (kind: PassKind, file: string) => boolean;
  /** The files that changed from a commit to HEAD, or undefined when the commit is not in this clone. */
  readonly changedSince: (
    commit: string,
  ) => Promise<readonly string[] | undefined>;
  /** The reports of a pass, the newest first. */
  readonly reports: (kind: PassKind) => Promise<readonly PassReport[]>;
}

export interface PassVerdict {
  /** The lines of the Release PR for each report that shows this release on a phone. */
  readonly evidence: readonly string[];
  /** The reminder of the passes to run, or that the release needs none; undefined when each needed report is valid. The release goes on in each case. */
  readonly reminder: string | undefined;
}

/**
 * Which phone passes a ZotLit release needs, and the reports that show it on
 * a phone. A pass is needed when the release changes code that it runs since
 * the last release, and its newest report from a phone is valid when it is
 * from a clean tree, with no change to that code after its commit. The
 * release never stops here: a needed pass with no valid report gives a
 * reminder that names the command of the pass.
 */
export async function phonePass(inputs: PassInputs): Promise<PassVerdict> {
  const sinceTag =
    inputs.tag === undefined
      ? undefined
      : await inputs.changedSince(inputs.tag);
  const changedAfter = async (report: string) => {
    const stamp = readStamp(report);
    return stamp === undefined ? [] : inputs.changedSince(stamp.commit);
  };
  const evidence: string[] = [];
  const toRun: string[] = [];
  let needed = 0;
  for (const kind of ["plugin", "search"] as const) {
    const pass = PASSES[kind];
    const runs = (file: string) => inputs.runs(kind, file);
    const changed = sinceTag?.filter((file) => isPassInput(file) && runs(file));
    if (changed?.length === 0) continue;
    needed += 1;
    const reports = await inputs.reports(kind);
    const report =
      reports.find(({ text }) => readStamp(text)?.phone != null) ?? reports[0];
    const problems =
      report === undefined
        ? [`${PASS_FOLDER} has no ${pass.file}`]
        : reportProblems(kind, report.text, {
            changedAfter: await changedAfter(report.text),
            runs,
          }).map((problem) => `${report.path}: ${problem}`);
    if (report !== undefined && problems.length === 0) {
      evidence.push(...reportEvidence(pass.title, report.text));
      continue;
    }
    toRun.push(
      `- \`PHONE_MODE=${pass.mode} pnpm --filter @zotlit/obsidian measure:phone-search\`: the release changes ${pass.code} ${changed === undefined ? "with no tag of the last ZotLit release in this clone" : `since ${inputs.tag}: ${listed(changed)}`}.`,
      ...problems.map((problem) => `  - ${problem}`),
    );
  }
  if (toRun.length > 0)
    return {
      evidence,
      reminder: [
        "Reminder: run the phone pass before you merge the Release PR. The release goes on. Run each pass below in a checkout of the release with no uncommitted change, on a phone with Obsidian unlocked in the foreground. Set PHONE_VAULT to the name of its test vault, and for an Android phone also PHONE_DEVICE=android and PHONE_SERIAL to its serial of adb devices -l. When the Release PR is open already, paste the report into it:",
        ...toRun,
      ].join("\n"),
    };
  return {
    evidence,
    reminder:
      needed === 0
        ? `Reminder: this release changes no search or mobile code since ${inputs.tag}, so it needs no phone pass. Run one when a change can act on a phone in a way that this check does not see.`
        : undefined,
  };
}

export async function repositoryInputs(
  root: string,
  tag: string | undefined,
): Promise<PassInputs> {
  const graph = async (zone: ZoneName, files: readonly string[]) =>
    moduleFiles(root, {
      zone,
      roots: files.map((file) => join(root, file)),
      contentMappers: CONTENT_MAPPERS,
    });
  const search = new Set(await graph("worker", [PASS_WORKER]));
  const mobile = new Set([
    ...(await graph(
      "obsidian",
      Object.values(BUILT_ROOTS).map(({ app, entry }) => `${app}/${entry}`),
    )),
    ...(await graph("worker", globSync(MOBILE_WORKER_ROOTS, { cwd: root }))),
  ]);
  const engine = (file: string) =>
    SEARCH_TOKENIZER_FILES.some(
      (source) => file === source || file.startsWith(`${source}/`),
    );
  const runs = { plugin: mobile, search } as const;
  return {
    tag,
    runs: (kind, file) => runs[kind].has(file) || engine(file),
    changedSince: async (commit) => {
      try {
        return lines(
          execFileSync(
            "git",
            ["diff", "--no-renames", "--name-only", commit, "HEAD"],
            {
              cwd: root,
              encoding: "utf8",
              stdio: ["ignore", "pipe", "ignore"],
            },
          ),
        );
      } catch {
        return undefined;
      }
    },
    reports: async (kind) => {
      const folder = join(root, PASS_FOLDER);
      if (!existsSync(folder)) return [];
      return readdirSync(folder)
        .map((run) => `${PASS_FOLDER}/${run}/${PASSES[kind].file}`)
        .filter((path) => existsSync(join(root, path)))
        .map((path) => ({ path, time: statSync(join(root, path)).mtimeMs }))
        .toSorted((a, b) => b.time - a.time)
        .map(({ path }) => ({
          path,
          text: readFileSync(join(root, path), "utf8"),
        }));
    },
  };
}
