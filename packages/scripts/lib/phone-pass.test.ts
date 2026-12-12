import { existsSync, globSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { PassInputs, PassKind } from "./phone-pass.ts";
import {
  isPassInput,
  MOBILE_WORKER_ROOTS,
  PASS_WORKER,
  passStamp,
  phonePass,
  readStamp,
  reportProblems,
} from "./phone-pass.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OLDER = "fedcba9876543210fedcba9876543210fedcba98";
const ROOT = join(import.meta.dirname, "../../..");

const stamped = (
  phone: string | null,
  { commit = COMMIT, uncommitted = [] as readonly string[] } = {},
) => passStamp({ commit, phone, uncommitted });

const searchReport = (
  same: readonly string[],
  phone: string | null,
  stamp: Parameters<typeof stamped>[1] = {},
) =>
  [
    "| Items | Same as the Mac | Queries |",
    "| --- | --- | --- |",
    ...same.map((cell, row) => `| ${row + 1}000 | ${cell} | 40 |`),
    "",
    "User agent of the page: Mozilla/5.0",
    "",
    stamped(phone, stamp),
    "",
  ].join("\n");

const pluginReport = (
  problems: string,
  stamp: Parameters<typeof stamped>[1] = {},
) =>
  [
    "| Step | Time | What the rows showed |",
    "| --- | --- | --- |",
    "| First sync | 12 s | ready |",
    "",
    problems,
    "",
    stamped("Pixel 7a", stamp),
    "",
  ].join("\n");

const MOBILE = "packages/web-library/src/sync.ts";
const SEARCH = "packages/zotero-reads/src/worker/serve-web.ts";
/** The plugin pass runs both files; the search pass runs the search Worker only. */
const runs = (kind: PassKind, file: string) =>
  file === SEARCH || (kind === "plugin" && file === MOBILE);
const RELEASE_COMMIT = [
  "apps/obsidian/package.json",
  "manifest.json",
  "versions.json",
  "pnpm-lock.yaml",
];

describe("the stamp of a phone pass report", () => {
  it("reads back the commit, the phone or null for WebKit on the Mac, and the uncommitted files", () => {
    expect(readStamp(stamped("iPhone"))).toEqual({
      commit: COMMIT,
      phone: "iPhone",
      uncommitted: [],
    });
    expect(
      readStamp(stamped(null, { uncommitted: [MOBILE, "docs/a.md"] })),
    ).toEqual({
      commit: COMMIT,
      phone: null,
      uncommitted: [MOBILE, "docs/a.md"],
    });
  });

  it("reads no stamp from a report of an earlier run.phone.ts", () => {
    expect(readStamp(`Commit: ${COMMIT}\nPhone: iPhone`)).toBeUndefined();
    expect(readStamp("Phone: iPhone\nCommit: 3be4cbed5")).toBeUndefined();
  });

  it("names Worker roots of the Mobile build that exist", () => {
    expect(existsSync(join(ROOT, PASS_WORKER))).toBe(true);
    for (const root of MOBILE_WORKER_ROOTS)
      expect(globSync(root, { cwd: ROOT })).not.toEqual([]);
  });
});

describe("isPassInput", () => {
  it("leaves out version files, tests, and packages/e2e, apps/zotero and packages/scripts", () => {
    expect(
      [
        ...RELEASE_COMMIT,
        "apps/reader/versions.json",
        "packages/db/src/search.test.ts",
        "packages/db/src/__fixtures__/rows.ts",
        "packages/e2e/src/journeys/sync.e2e.ts",
        "apps/zotero/src/index.ts",
        "packages/scripts/lib/phone-pass.ts",
      ].filter(isPassInput),
    ).toEqual([]);
    expect(isPassInput(MOBILE)).toBe(true);
  });
});

describe("reportProblems", () => {
  const check = (changedAfter: readonly string[] | undefined = []) => ({
    changedAfter,
    runs: (file: string) => runs("search", file),
  });

  it("accepts a search report from a phone at the code of the release", () => {
    expect(
      reportProblems("search", searchReport(["yes", "yes"], "iPhone"), check()),
    ).toEqual([]);
  });

  it("refuses a pass in WebKit, a row that differs from the Mac, and a report older than a change that it covers", () => {
    expect(
      reportProblems(
        "search",
        searchReport(["yes", "no phone run"], null),
        check([SEARCH]),
      ),
    ).toEqual([
      "it ran in WebKit on the Mac, not on a phone",
      `the search Worker or the SQLite Engine changed after 012345678, the commit of the pass: ${SEARCH}`,
      "not the Mac's answers: 2000 items: no phone run",
    ]);
  });

  it("refuses a pass on a tree with uncommitted changes in the code that it covers, and only those", () => {
    expect(
      reportProblems(
        "search",
        searchReport(["yes"], "iPhone", { uncommitted: [SEARCH, "docs/a.md"] }),
        check(),
      ),
    ).toEqual([
      `it ran with uncommitted changes in the search Worker or the SQLite Engine: ${SEARCH}`,
    ]);
    expect(
      reportProblems(
        "search",
        searchReport(["yes"], "iPhone", { uncommitted: ["docs/a.md"] }),
        check(),
      ),
    ).toEqual([]);
  });

  it("refuses a report whose commit is not in this clone, and a report without a stamp", () => {
    expect(
      reportProblems("search", searchReport(["yes"], "iPhone"), {
        changedAfter: undefined,
        runs: () => true,
      }),
    ).toEqual(["012345678, the commit of the pass, is not in this clone"]);
    expect(reportProblems("plugin", "No problem.\n", check())).toEqual([
      "it ends with no Commit, Phone and Uncommitted lines; run the pass again with this version of run.phone.ts",
    ]);
  });

  it("accepts a plugin report with no problem, and refuses one with problems", () => {
    expect(
      reportProblems("plugin", pluginReport("No problem."), check()),
    ).toEqual([]);
    expect(
      reportProblems(
        "plugin",
        pluginReport("- the new sync did not end"),
        check(),
      ),
    ).toEqual(["it lists problems"]);
  });
});

describe("phonePass", () => {
  const inputs = (
    reports: Partial<Record<PassKind, readonly string[]>>,
    changes: {
      sinceTag?: readonly string[];
      sinceReport?: readonly string[];
    } = {},
  ): PassInputs => ({
    tag: "2.4.0-beta.3",
    runs,
    changedSince: async (commit) =>
      commit === "2.4.0-beta.3"
        ? (changes.sinceTag ?? [])
        : commit === COMMIT
          ? (changes.sinceReport ?? [])
          : undefined,
    reports: async (kind) =>
      (reports[kind] ?? []).map((text, at) => ({
        path: `run-${at}/${kind}.md`,
        text,
      })),
  });
  const plugin = [pluginReport("No problem.")];
  const search = [searchReport(["yes"], "iPhone")];

  it("lets a release with no search or mobile change go on with no report, and reminds the maintainer", async () => {
    const verdict = await phonePass(
      inputs(
        {},
        {
          sinceTag: [
            ...RELEASE_COMMIT,
            "apps/zotero/src/index.ts",
            "docs/adr/0120.md",
          ],
        },
      ),
    );
    expect(verdict.refusal).toBeUndefined();
    expect(verdict.evidence).toEqual([]);
    expect(verdict.reminder).toContain(
      "this release changes no search or mobile code since 2.4.0-beta.3",
    );
  });

  it("asks for the plugin report only when the release changes the Mobile build but not search, and says what to run", async () => {
    const verdict = await phonePass(inputs({}, { sinceTag: [MOBILE] }));
    expect(verdict.reminder).toBeUndefined();
    expect(verdict.refusal).toContain(
      "has no plugin-report.md, and the release changes the Mobile build since 2.4.0-beta.3: packages/web-library/src/sync.ts. Run `PHONE_MODE=plugin",
    );
    expect(verdict.refusal).not.toContain("has no report.md");
    expect(
      await phonePass(inputs({ plugin }, { sinceTag: [MOBILE] })),
    ).toMatchObject({
      refusal: undefined,
    });
  });

  it("asks for both reports when the release changes the search Worker, and puts each in the evidence", async () => {
    const without = await phonePass(inputs({ plugin }, { sinceTag: [SEARCH] }));
    expect(without.refusal).toContain("has no report.md");
    const both = await phonePass(
      inputs({ plugin, search }, { sinceTag: [SEARCH] }),
    );
    expect(both.refusal).toBeUndefined();
    expect(both.evidence.filter((line) => line.startsWith("- "))).toEqual([
      "- Phone pass, ZotLit steps, at 012345678 on Pixel 7a:",
      "- Phone search pass, at 012345678 on iPhone:",
    ]);
  });

  it("asks for both reports when this clone has no tag of the last release", async () => {
    const verdict = await phonePass({ ...inputs({}), tag: undefined });
    expect(verdict.refusal).toContain("has no plugin-report.md");
    expect(verdict.refusal).toContain("has no report.md");
  });

  it("refuses a stale report: the code that it covers changed after its commit", async () => {
    const verdict = await phonePass(
      inputs({ plugin }, { sinceTag: [MOBILE], sinceReport: [MOBILE] }),
    );
    expect(verdict.refusal).toContain(
      "run-0/plugin.md: the Mobile build changed after 012345678, the commit of the pass: packages/web-library/src/sync.ts",
    );
  });

  it("keeps a report valid across the release commit, which changes only version files", async () => {
    const verdict = await phonePass({
      ...inputs(
        { plugin, search },
        { sinceTag: [MOBILE], sinceReport: RELEASE_COMMIT },
      ),
      runs: () => true,
    });
    expect(verdict.refusal).toBeUndefined();
    expect(verdict.evidence[0]).toBe(
      "- Phone pass, ZotLit steps, at 012345678 on Pixel 7a:",
    );
  });

  it("reads the newest report from a phone, past a newer one from WebKit on the Mac", async () => {
    const webkit = searchReport(["yes"], null, { commit: OLDER });
    const verdict = await phonePass(
      inputs({ plugin, search: [webkit, ...search] }, { sinceTag: [SEARCH] }),
    );
    expect(verdict.refusal).toBeUndefined();
  });
});
