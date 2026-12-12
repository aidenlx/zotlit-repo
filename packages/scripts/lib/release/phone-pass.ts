/**
 * The phone pass (apps/obsidian/scripts/phone-search/run.phone.ts) ends each
 * report with a stamp, and pnpm release reads it back before it opens a
 * Release PR of ZotLit.
 */

/** The entry of the Worker that answers search on Obsidian Mobile. */
export const PASS_WORKER = "apps/obsidian/src/worker/zotero-reads-web-root.ts";

/** The report of the steps that need ZotLit itself: sync, remove, sync again. */
export const PLUGIN_REPORT = "plugin-report.md";

/** The report of the search pass across the library sizes. */
export const SEARCH_REPORT = "report.md";

export interface PassStamp {
  /** The full commit that the pass built. */
  readonly commit: string;
  /** The phone, or null for a pass in WebKit on the Mac. */
  readonly phone: string | null;
}

const NO_PHONE = "none (WebKit on the Mac)";

export function passStamp({ commit, phone }: PassStamp): string {
  return `Commit: ${commit}\nPhone: ${phone ?? NO_PHONE}`;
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
  if (commit === undefined || !/^[0-9a-f]{40}$/u.test(commit)) return undefined;
  if (phone === undefined) return undefined;
  return { commit, phone: phone === NO_PHONE ? null : phone };
}

/** A file whose change can change what the phone runs: not Markdown, and not under docs/, .github/ or .agents/. */
export function isBuildInput(file: string): boolean {
  return (
    !file.endsWith(".md") &&
    !["docs/", ".github/", ".agents/"].some((folder) => file.startsWith(folder))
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

/**
 * Why a report does not show the code of this release on a phone. `changed`
 * lists the files that the release changed since the commit of the report and
 * that the report must cover.
 */
export function reportProblems(
  kind: "plugin" | "search",
  report: string,
  changed: readonly string[],
): string[] {
  const stamp = readStamp(report);
  if (stamp === undefined)
    return [
      "it ends with no Commit and Phone lines; run the pass again with this version of run.phone.ts",
    ];
  const problems: string[] = [];
  if (stamp.phone === null)
    problems.push("it ran in WebKit on the Mac, not on a phone");
  if (changed.length > 0)
    problems.push(
      `the release changed ${changed.length} file(s) after ${stamp.commit.slice(0, 9)}, the commit of the pass: ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", …" : ""}`,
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

interface NeededReport {
  readonly kind: "plugin" | "search";
  readonly file: string;
  readonly title: string;
}

export interface PassInputs {
  /** The tag of the ZotLit version that this release follows. */
  readonly tag: string;
  readonly tagged: boolean;
  /** The files of the search Worker, and the SQLite Engine, that changed since a commit. */
  readonly searchSince: (commit: string) => Promise<readonly string[]>;
  /** Every file that changed since a commit. */
  readonly changedSince: (commit: string) => Promise<readonly string[]>;
  /** The folder that --phone-report names. */
  readonly folder: string | undefined;
  readonly readReport: (path: string) => Promise<string | undefined>;
}

export type PassVerdict =
  | { readonly kind: "shown"; readonly evidence: readonly string[] }
  | { readonly kind: "not-shown"; readonly message: string };

/**
 * Whether the phone pass shows a ZotLit release on a phone: the plugin report
 * at its code for each release, and the search report as well when the release
 * changes the search Worker or the SQLite Engine since the last release.
 */
export async function phonePass(inputs: PassInputs): Promise<PassVerdict> {
  const searchChanged = inputs.tagged
    ? await inputs.searchSince(inputs.tag)
    : [];
  const needed: readonly NeededReport[] = [
    { kind: "plugin", file: PLUGIN_REPORT, title: "Phone pass, ZotLit steps" },
    ...(searchChanged.length > 0 || !inputs.tagged
      ? [
          {
            kind: "search",
            file: SEARCH_REPORT,
            title: "Phone search pass",
          } as const,
        ]
      : []),
  ];
  if (inputs.folder === undefined)
    return {
      kind: "not-shown",
      message: `A ZotLit release needs ${needed.map(({ file }) => file).join(" and ")} of the phone pass at this code${searchChanged.length > 0 ? `, because it changes the search Worker or the SQLite Engine since ${inputs.tag} (${searchChanged.slice(0, 3).join(", ")})` : ""}. Run \`pnpm --filter @zotlit/obsidian measure:phone-search\` with PHONE_MODE=plugin${needed.length > 1 ? " and with PHONE_MODE=phone" : ""} on an iPhone or an Android phone (CONTRIBUTING.md, Releasing), and give the folder of the reports with --phone-report <dir>.`,
    };
  const evidence: string[] = [];
  const problems: string[] = [];
  for (const { kind, file, title } of needed) {
    const path = `${inputs.folder.replace(/\/$/u, "")}/${file}`;
    const report = await inputs.readReport(path);
    if (report === undefined) {
      problems.push(`${path}: there is no such file`);
      continue;
    }
    const stamp = readStamp(report);
    const changed =
      stamp === undefined
        ? []
        : kind === "plugin"
          ? (await inputs.changedSince(stamp.commit)).filter(isBuildInput)
          : await inputs.searchSince(stamp.commit);
    const found = reportProblems(kind, report, changed);
    problems.push(...found.map((problem) => `${path}: ${problem}`));
    if (found.length === 0) evidence.push(...reportEvidence(title, report));
  }
  return problems.length > 0
    ? {
        kind: "not-shown",
        message: `The phone pass does not show this release on a phone:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
      }
    : { kind: "shown", evidence };
}
