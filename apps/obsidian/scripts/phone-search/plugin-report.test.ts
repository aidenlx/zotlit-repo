import { describe, expect, it } from "vitest";

import type { PluginReport, PluginSync } from "./plugin-report.ts";
import {
  pluginProblems,
  pollStep,
  searchProblems,
  syncStep,
} from "./plugin-report.ts";

const NAMES = {
  ready: "Ready.",
  upToDate: "Up to date.",
  downloading: "Downloading items and collections: ",
  keyRecord: "zotlit-zotero-web-api-key-secret",
};
const MAC = [
  { q: "Pe", hits: [["AAAA2222", null] as const, ["BBBB3333", null] as const] },
  { q: "Li Wei", hits: [["CCCC4444", null] as const] },
];
const job = (value: object) => ({
  status: 0,
  stdout: JSON.stringify({ id: "read-1", ...value }),
});

describe("the next step of a sync in the plugin steps", () => {
  it("ends when the online library is up to date and the Search index row is ready", () => {
    expect(
      syncStep(
        { searchIndex: "Ready.", status: "Up to date. Last sync: today." },
        NAMES,
        true,
      ),
    ).toBe("ready");
  });

  it("searches once while the library downloads, then waits", () => {
    const downloading = {
      searchIndex: "Ready.",
      status: "Downloading items and collections: 10 of 99…",
    };
    expect(syncStep(downloading, NAMES, false)).toBe("probe");
    expect(syncStep(downloading, NAMES, true)).toBe("wait");
  });

  it("waits with no search before the download starts", () => {
    expect(
      syncStep(
        { searchIndex: "Ready.", status: "Checking the online library…" },
        NAMES,
        false,
      ),
    ).toBe("wait");
  });

  it("waits while the index builds after the download", () => {
    expect(
      syncStep(
        {
          searchIndex:
            "Preparing search of your Zotero library: 5 of 99 items done.",
          status: "Up to date. Last sync: today.",
        },
        NAMES,
        true,
      ),
    ).toBe("wait");
  });
});

describe("a poll of a plugin step", () => {
  it("waits on a busy inspector and on a running job, and keeps the time origin of the page", () => {
    expect(
      pollStep(
        "read",
        { status: 2, stdout: "NO ANSWER" },
        { id: "read-1", origin: null },
      ),
    ).toEqual({
      kind: "wait",
      origin: null,
    });
    expect(
      pollStep("read", job({ running: true, origin: 100 }), {
        id: "read-1",
        origin: null,
      }),
    ).toEqual({ kind: "wait", origin: 100 });
  });

  it("waits while the poll still reads the job of the step before", () => {
    expect(
      pollStep(
        "read",
        job({ id: "remove-1", running: false, value: "{}", origin: 100 }),
        { id: "read-1", origin: 100 },
      ),
    ).toEqual({ kind: "wait", origin: 100 });
  });

  it("gives the value of a job that ended", () => {
    expect(
      pollStep(
        "read",
        job({ running: false, value: JSON.stringify({ a: 1 }), origin: 100 }),
        { id: "read-1", origin: 100 },
      ),
    ).toEqual({ kind: "done", value: { a: 1 } });
  });

  it("fails on a reloaded page, a lost job, a failed job and a failed inspector", () => {
    expect(
      pollStep("read", job({ running: true, origin: 5_000 }), {
        id: "read-1",
        origin: 100,
      }),
    ).toMatchObject({
      kind: "fail",
      message: "The page on the phone reloaded during the plugin step read",
    });
    expect(
      pollStep("read", job({ missing: true, origin: 100 }), {
        id: "read-1",
        origin: 100,
      }),
    ).toMatchObject({ kind: "fail" });
    expect(
      pollStep("read", job({ running: false, error: "no row", origin: 100 }), {
        id: "read-1",
        origin: 100,
      }),
    ).toEqual({
      kind: "fail",
      message: "The plugin step read failed on the phone: no row",
    });
    expect(
      pollStep(
        "read",
        { status: 1, stdout: "ERROR stack" },
        { id: "read-1", origin: 100 },
      ),
    ).toMatchObject({ kind: "fail" });
  });
});

describe("the searches of the plugin steps", () => {
  it("pass when each answer holds the Mac's first papers in the same order", () => {
    expect(
      searchProblems([{ q: "Pe", ms: 3, keys: ["AAAA2222", "BBBB3333"] }], MAC),
    ).toEqual([]);
  });

  it("fail on another order, a failed search or a query that the Mac did not answer", () => {
    expect(
      searchProblems(
        [
          { q: "Pe", ms: 3, keys: ["BBBB3333", "AAAA2222"] },
          { q: "Li Wei", ms: 2, error: "closed" },
          { q: "xy", ms: 1, keys: [] },
        ],
        MAC,
      ),
    ).toEqual([
      'the search for "Pe" gave other papers than the Mac',
      'the search for "Li Wei" failed: closed',
      'the search for "xy" gave other papers than the Mac',
    ]);
  });
});

const synced = (duringSync: PluginSync["duringSync"] = null): PluginSync => ({
  ms: 40_000,
  seen: [],
  duringSync,
});
const removed = {
  searchIndex: null,
  status: null,
  secretKept: true,
  records: { [NAMES.keyRecord]: null },
  vaultPool: false,
};
const passing: PluginReport = {
  items: 99,
  firstSync: synced(),
  firstSearch: [{ q: "Pe", ms: 3, keys: ["AAAA2222", "BBBB3333"] }],
  remove: { ms: 200, after: removed },
  afterRemove: { state: removed, search: [{ q: "Pe", ms: 1, keys: [] }] },
  secondSync: synced(),
  secondSearch: [{ q: "Li Wei", ms: 2, keys: ["CCCC4444"] }],
  restore: { same: true },
};

describe("the verdict of the plugin steps", () => {
  it("passes a run whose syncs end, whose searches match the Mac, whose removal deletes the data and keeps the key, and whose restore ends", () => {
    expect(pluginProblems(passing, MAC, NAMES)).toEqual([]);
  });

  it("fails an empty answer during the first download while the Search index row shows ready", () => {
    const empty = synced({
      at: 44_000,
      searchIndex: "Ready.",
      status: "Downloading items and collections: 69450 of 99392…",
      answers: [
        { q: "Pe", ms: 0, keys: [] },
        { q: "Ul", ms: 0, keys: [] },
      ],
    });
    expect(
      pluginProblems({ ...passing, firstSync: empty }, MAC, NAMES),
    ).toEqual([
      'during the download of the first sync, the Search index row showed "Ready." and 2 searches gave no paper and no guidance',
    ]);
  });

  it("passes an empty answer during the download when the Search index row gives guidance", () => {
    const guided = synced({
      at: 44_000,
      searchIndex:
        "Preparing search of your Zotero library: 0 of 99392 items done.",
      status: "Downloading items and collections: 69450 of 99392…",
      answers: [{ q: "Pe", ms: 0, keys: [] }],
    });
    expect(
      pluginProblems(
        { ...passing, firstSync: guided, secondSync: guided },
        MAC,
        NAMES,
      ),
    ).toEqual([]);
  });

  it("fails a removal that keeps the data or the key link, or deletes the key, and a search that still finds papers after it", () => {
    const kept = {
      ...removed,
      vaultPool: true,
      secretKept: false,
      records: { [NAMES.keyRecord]: "zotlit-phone-pass-key" },
    };
    expect(
      pluginProblems(
        {
          ...passing,
          remove: { ms: 200, after: kept },
          afterRemove: {
            state: kept,
            search: [{ q: "Pe", ms: 1, keys: ["AAAA2222"] }],
          },
        },
        MAC,
        NAMES,
      ),
    ).toEqual([
      "the removal kept the data of this vault on the phone",
      "the removal kept the link to the key",
      "the removal deleted the key from the keychain",
      'after the removal, the search for "Pe" still found papers',
    ]);
  });

  it("fails a run that stopped, a sync that did not end and a restore that did not finish", () => {
    const {
      remove: _remove,
      afterRemove: _after,
      secondSync: _second,
      secondSearch: _search,
      ...stopped
    } = passing;
    expect(
      pluginProblems(
        {
          ...stopped,
          failure: "Error: The first sync did not end in time",
          firstSync: { ms: null, seen: [], duringSync: null },
          restore: "Error: No backup of the pass is in the vault",
        },
        MAC,
        NAMES,
      ),
    ).toEqual([
      "the plugin steps stopped: Error: The first sync did not end in time",
      "the first sync did not end with an up-to-date library and a ready search index",
      "the removal of the data of this vault did not run",
      "the new sync did not run",
      "the restore of the test vault did not finish: Error: No backup of the pass is in the vault",
    ]);
  });
});
