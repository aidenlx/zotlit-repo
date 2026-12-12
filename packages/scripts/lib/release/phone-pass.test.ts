import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  isBuildInput,
  PASS_WORKER,
  passStamp,
  phonePass,
  readStamp,
  reportProblems,
} from "./phone-pass.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const ROOT = join(import.meta.dirname, "../../../..");

const searchReport = (same: readonly string[], phone: string | null) =>
  [
    "| Items | Same as the Mac | Queries |",
    "| --- | --- | --- |",
    ...same.map((cell, row) => `| ${row + 1}000 | ${cell} | 40 |`),
    "",
    "User agent of the page: Mozilla/5.0",
    "",
    passStamp({ commit: COMMIT, phone }),
    "",
  ].join("\n");

const pluginReport = (problems: string) =>
  [
    "| Step | Time | What the rows showed |",
    "| --- | --- | --- |",
    "| First sync | 12 s | ready |",
    "",
    problems,
    "",
    passStamp({ commit: COMMIT, phone: "Pixel 7a" }),
    "",
  ].join("\n");

describe("the stamp of a phone pass report", () => {
  it("reads back the commit and the phone, and null for a pass in WebKit on the Mac", () => {
    expect(readStamp(passStamp({ commit: COMMIT, phone: "iPhone" }))).toEqual({
      commit: COMMIT,
      phone: "iPhone",
    });
    expect(readStamp(passStamp({ commit: COMMIT, phone: null }))).toEqual({
      commit: COMMIT,
      phone: null,
    });
    expect(readStamp("Phone: iPhone\nCommit: 3be4cbed5")).toBeUndefined();
  });

  it("names the Worker entry that the phone build of ZotLit embeds", () => {
    expect(existsSync(join(ROOT, PASS_WORKER))).toBe(true);
  });
});

describe("reportProblems", () => {
  it("accepts a search report from a phone at the code of the release", () => {
    expect(
      reportProblems("search", searchReport(["yes", "yes"], "iPhone"), []),
    ).toEqual([]);
  });

  it("refuses a pass in WebKit, a row that differs from the Mac, and a report older than a change it covers", () => {
    expect(
      reportProblems("search", searchReport(["yes", "no phone run"], null), [
        "packages/db/src/search.ts",
      ]),
    ).toEqual([
      "it ran in WebKit on the Mac, not on a phone",
      "the release changed 1 file(s) after 012345678, the commit of the pass: packages/db/src/search.ts",
      "not the Mac's answers: 2000 items: no phone run",
    ]);
  });

  it("refuses a report without a stamp", () => {
    expect(reportProblems("plugin", "No problem.\n", [])).toEqual([
      "it ends with no Commit and Phone lines; run the pass again with this version of run.phone.ts",
    ]);
  });

  it("accepts a plugin report with no problem, and refuses one with problems", () => {
    expect(reportProblems("plugin", pluginReport("No problem."), [])).toEqual(
      [],
    );
    expect(
      reportProblems("plugin", pluginReport("- the new sync did not end"), []),
    ).toEqual(["it lists problems"]);
  });
});

describe("isBuildInput", () => {
  it("leaves out the files that no build reads", () => {
    expect(
      [
        "CONTRIBUTING.md",
        "docs/adr/0120.md",
        ".github/workflows/ci.yml",
      ].filter(isBuildInput),
    ).toEqual([]);
    expect(isBuildInput("packages/web-library/src/sync.ts")).toBe(true);
    expect(isBuildInput("pnpm-lock.yaml")).toBe(true);
  });
});

describe("phonePass", () => {
  const inputs = (
    reports: Readonly<Record<string, string>>,
    changes: { search?: readonly string[]; all?: readonly string[] } = {},
  ) => ({
    tag: "obsidian-v2.4.0-beta.3",
    tagged: true,
    searchSince: async (commit: string) =>
      commit === COMMIT ? [] : (changes.search ?? []),
    changedSince: async (commit: string) =>
      commit === COMMIT ? [] : (changes.all ?? []),
    folder: "out",
    readReport: async (path: string) => reports[path],
  });
  const plugin = { "out/plugin-report.md": pluginReport("No problem.") };

  it("asks for the plugin report of every ZotLit release, and for no folder at all says what to run", async () => {
    const verdict = await phonePass({ ...inputs({}), folder: undefined });
    expect(verdict.kind).toBe("not-shown");
    expect(verdict.kind === "not-shown" && verdict.message).toContain(
      "needs plugin-report.md of the phone pass",
    );
    expect(await phonePass(inputs({}))).toEqual({
      kind: "not-shown",
      message:
        "The phone pass does not show this release on a phone:\n- out/plugin-report.md: there is no such file",
    });
  });

  it("asks for the search report too when the release changes the search Worker since the last tag", async () => {
    const changed = {
      search: ["packages/zotero-reads/src/worker/serve-web.ts"],
    };
    const without = await phonePass(inputs(plugin, changed));
    expect(without.kind === "not-shown" && without.message).toContain(
      "out/report.md: there is no such file",
    );
    const both = await phonePass(
      inputs(
        { ...plugin, "out/report.md": searchReport(["yes"], "iPhone") },
        changed,
      ),
    );
    expect(both.kind).toBe("shown");
  });

  it("puts each report in the evidence of the Release PR", async () => {
    const verdict = await phonePass(inputs(plugin));
    expect(verdict).toMatchObject({ kind: "shown" });
    expect(verdict.kind === "shown" && verdict.evidence[0]).toBe(
      "- Phone pass, ZotLit steps, at 012345678 on Pixel 7a:",
    );
  });
});
