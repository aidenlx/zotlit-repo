import { existsSync, globSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { PassInputs, PassKind, PassVerdict } from "./phone-pass.ts";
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

  it("finds a pass in WebKit, a row that differs from the Mac, and a report older than a change that it covers", () => {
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

  it("finds a pass on a tree with uncommitted changes in the code that it covers, and only those", () => {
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

  it("finds a report whose commit is not in this clone, and a report without a stamp", () => {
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

  it("accepts a plugin report with no problem, and finds one with problems", () => {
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
  const PLUGIN_RUN =
    "- `PHONE_MODE=plugin pnpm --filter @zotlit/obsidian measure:phone-search`";
  const SEARCH_RUN =
    "- `PHONE_MODE=phone pnpm --filter @zotlit/obsidian measure:phone-search`";
  const PLUGIN_EVIDENCE =
    "- Phone pass, ZotLit steps, at 012345678 on Pixel 7a:";
  const SEARCH_EVIDENCE = "- Phone search pass, at 012345678 on iPhone:";

  /** The release goes on: the verdict holds the evidence of each valid report and a reminder with each part, and nothing that stops the release. */
  const expectGoesOn = (
    verdict: PassVerdict,
    evidence: readonly string[],
    ...reminder: readonly string[]
  ) => {
    expect(Object.keys(verdict).toSorted()).toEqual(["evidence", "reminder"]);
    expect(verdict.evidence.filter((line) => line.startsWith("- "))).toEqual(
      evidence,
    );
    for (const part of reminder) expect(verdict.reminder).toContain(part);
  };

  it("lets a release with no search or mobile change go on with no report, and reminds the maintainer", async () => {
    expectGoesOn(
      await phonePass(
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
      ),
      [],
      "this release changes no search or mobile code since 2.4.0-beta.3",
    );
  });

  it("reminds of the plugin pass with no plugin report when the release changes the Mobile build but not search, and goes on", async () => {
    const verdict = await phonePass(inputs({}, { sinceTag: [MOBILE] }));
    expectGoesOn(
      verdict,
      [],
      "The release goes on",
      `${PLUGIN_RUN}: the release changes the Mobile build since 2.4.0-beta.3: ${MOBILE}.`,
      "  - apps/obsidian/.scratch/phone-search has no plugin-report.md",
    );
    expect(verdict.reminder).not.toContain("PHONE_MODE=phone");
    expect(
      (await phonePass(inputs({ plugin }, { sinceTag: [MOBILE] }))).reminder,
    ).toBeUndefined();
  });

  it("reminds of the search pass with no search report when the release changes the search Worker, and puts each valid report in the evidence", async () => {
    const without = await phonePass(inputs({ plugin }, { sinceTag: [SEARCH] }));
    expectGoesOn(
      without,
      [PLUGIN_EVIDENCE],
      `${SEARCH_RUN}: the release changes the search Worker or the SQLite Engine since 2.4.0-beta.3: ${SEARCH}.`,
      "has no report.md",
    );
    expect(without.reminder).not.toContain("PHONE_MODE=plugin");
    const both = await phonePass(
      inputs({ plugin, search }, { sinceTag: [SEARCH] }),
    );
    expect(both.reminder).toBeUndefined();
    expect(both.evidence.filter((line) => line.startsWith("- "))).toEqual([
      PLUGIN_EVIDENCE,
      SEARCH_EVIDENCE,
    ]);
  });

  it("reminds of both passes when this clone has no tag of the last release, and goes on", async () => {
    expectGoesOn(
      await phonePass({ ...inputs({}), tag: undefined }),
      [],
      `${PLUGIN_RUN}: the release changes the Mobile build with no tag of the last ZotLit release in this clone.`,
      "has no plugin-report.md",
      `${SEARCH_RUN}: the release changes the search Worker or the SQLite Engine with no tag`,
      "has no report.md",
    );
  });

  it("reminds of the pass of a stale report, whose code changed after its commit, and leaves the report out of the evidence", async () => {
    expectGoesOn(
      await phonePass(
        inputs({ plugin }, { sinceTag: [MOBILE], sinceReport: [MOBILE] }),
      ),
      [],
      PLUGIN_RUN,
      `  - run-0/plugin.md: the Mobile build changed after 012345678, the commit of the pass: ${MOBILE}`,
    );
  });

  it.each([
    [
      "from WebKit on the Mac",
      searchReport(["yes"], null),
      "it ran in WebKit on the Mac",
    ],
    [
      "that differs from the Mac",
      searchReport(["no phone run"], "iPhone"),
      "not the Mac's answers",
    ],
    [
      "from a tree with an uncommitted Worker file",
      searchReport(["yes"], "iPhone", { uncommitted: [SEARCH] }),
      "it ran with uncommitted changes",
    ],
    [
      "whose commit is not in this clone",
      searchReport(["yes"], "iPhone", { commit: OLDER }),
      "the commit of the pass, is not in this clone",
    ],
  ])(
    "reminds of the search pass for a report %s, and goes on",
    async (_, report, problem) => {
      const verdict = await phonePass(
        inputs({ plugin, search: [report] }, { sinceTag: [SEARCH] }),
      );
      expectGoesOn(
        verdict,
        [PLUGIN_EVIDENCE],
        SEARCH_RUN,
        "  - run-0/search.md: ",
      );
      expect(verdict.reminder).toContain(problem);
    },
  );

  it("reminds of the plugin pass for a plugin report that lists problems, and goes on", async () => {
    expectGoesOn(
      await phonePass(
        inputs(
          { plugin: [pluginReport("- the new sync did not end")] },
          { sinceTag: [MOBILE] },
        ),
      ),
      [],
      PLUGIN_RUN,
      "  - run-0/plugin.md: it lists problems",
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
    expect(verdict.reminder).toBeUndefined();
    expect(verdict.evidence[0]).toBe(PLUGIN_EVIDENCE);
  });

  it("reads the newest report from a phone, past a newer one from WebKit on the Mac", async () => {
    const webkit = searchReport(["yes"], null, { commit: OLDER });
    const verdict = await phonePass(
      inputs({ plugin, search: [webkit, ...search] }, { sinceTag: [SEARCH] }),
    );
    expect(verdict.reminder).toBeUndefined();
  });
});
