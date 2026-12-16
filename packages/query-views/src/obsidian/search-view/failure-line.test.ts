import { describe, expect, it } from "vitest";

import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import chinesePack from "@zotlit/plugin-messages/zh-CN.json";

import { failureLine } from "./failure-line.ts";

const READY = { state: "ready", dbFileMissing: false } as const;

const inChinese = <A>(read: () => A): A => {
  try {
    runtime.install(chinesePack as Parameters<typeof runtime.install>[0]);
    return read();
  } finally {
    runtime.reset();
  }
};

describe("failureLine", () => {
  it("says in the language of the UI that the Zotero library cannot be read, with the settings row of the library source", () => {
    const unreadable = {
      text: "ZotLit cannot read your Zotero library. Check the library source in ZotLit's settings.",
      row: "settings_library_source",
    };
    expect(
      failureLine("source-unavailable", {
        state: "ready",
        dbFileMissing: true,
      }),
    ).toEqual(unreadable);
    expect(
      failureLine("source-unavailable", {
        state: "degraded",
        dbFileMissing: false,
      }),
    ).toEqual(unreadable);
    expect(failureLine("database-error", READY)).toEqual(unreadable);
    expect(inChinese(() => failureLine("database-error", READY))).toEqual({
      text: "ZotLit 无法读取 Zotero 文库。请在 ZotLit 设置中检查文库来源。",
      row: "settings_library_source",
    });
  });

  it("waits for a library that still loads", () => {
    expect(
      failureLine("source-unavailable", {
        state: "loading",
        dbFileMissing: false,
      }),
    ).toEqual({
      text: "Your Zotero library is still loading. The view shows results when it is ready.",
      row: null,
    });
  });

  it("points to the library scope when no library of the scope can be read", () => {
    expect(failureLine("no-library-available", READY).row).toBe(
      "settings_library_scope",
    );
  });

  it("gives one line of the catalog for a failure that the person cannot fix in the search", () => {
    const failed = {
      text: "ZotLit could not run this search. If this happens again, check the ZotLit log for details.",
      row: null,
    };
    expect(failureLine("invalid-search", READY)).toEqual(failed);
    expect(failureLine("query-id-in-use", READY)).toEqual(failed);
    expect(failureLine("online-result-too-large", READY)).toEqual(failed);
    expect(inChinese(() => failureLine("invalid-filter", READY).text)).toBe(
      "ZotLit 无法运行此搜索。如果再次出现此问题，请查看 ZotLit 日志了解详情。",
    );
  });
});
