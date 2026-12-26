import { describe, expect, it } from "vitest";

import { planItemFilter } from "@zotlit/item-query";
import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";

import type { LibraryRead } from "./reader-failure.ts";
import { readerFailure, readerFailureText } from "./reader-failure.ts";

const READS = {
  loading: { state: "loading", dbFileMissing: false },
  ready: { state: "ready", dbFileMissing: false },
  degraded: { state: "degraded", dbFileMissing: false },
  missing: { state: "degraded", dbFileMissing: true },
} as const satisfies Record<string, LibraryRead>;

describe("the reader text of a failed Query View", () => {
  it.each([
    ["loading", "query_view_failure_library_loading"],
    ["degraded", "query_view_failure_library_unavailable"],
    ["missing", "query_view_failure_database_missing"],
  ] as const)(
    "names the state of an unavailable library while it is %s",
    (read, key) => {
      expect(readerFailure("source-unavailable", READS[read])).toEqual({
        kind: "message",
        key,
      });
    },
  );

  it("names the Resource Pack when the library has no worker because of it", () => {
    const pack = { kind: "pack-absent" } as const;
    expect(
      readerFailureText(
        {
          code: "source-unavailable",
          message: "",
          hint: "",
        },
        { ...READS.degraded, error: { pack } },
      ),
    ).toBe(packStatusSentence("core", pack));
  });

  it.each([
    ["online-read-busy", "online_library_read_queue_full"],
    ["online-request-too-large", "online_library_read_large_request"],
    ["online-record-too-large", "online_library_read_large_record"],
    ["online-result-too-large", "query_view_failure_too_large"],
  ] as const)(
    "gives the refusal %s of the online library its recovery",
    (code, key) => {
      expect(readerFailure(code, READS.ready)).toEqual({
        kind: "message",
        key,
      });
    },
  );

  it.each(["query-memory-limit", "query-time-limit"] as const)(
    "gives %s the text of the query",
    (code) => {
      expect(readerFailure(code, READS.ready)).toEqual({ kind: "query-text" });
    },
  );

  it("hides the envelope of an internal failure and shows the envelope of a query fault", () => {
    expect(readerFailure("query-failed", READS.ready)).toEqual({
      kind: "message",
      key: "query_view_failure_internal",
    });
    expect(
      readerFailureText(
        {
          code: "unknown-field",
          message: "ENVELOPE-MESSAGE",
          hint: "ENVELOPE-HINT",
        },
        READS.ready,
      ),
    ).toBe("ENVELOPE-MESSAGE ENVELOPE-HINT");
  });

  it("drops the command line hint of a filter that reads this.item without a bound Item", () => {
    const planned = planItemFilter("this.item == item");
    expect("code" in planned && planned.code).toBe("unbound-context");
    if (!("code" in planned)) return;
    expect(planned.hint).toContain("zotlit:query");
    expect(readerFailureText(planned, READS.ready)).toBe(planned.message);
  });

  it("gives the field names of a correction in shell form, not the shell argument", () => {
    const text = readerFailureText(
      {
        code: "unknown-field",
        message: "ENVELOPE-MESSAGE",
        hint: `Try: fields='["title","date"]'`,
        suggestions: [`fields='["title","date"]'`],
        location: { argument: "fields" },
      },
      READS.ready,
    );
    expect(text).toBe("ENVELOPE-MESSAGE Try: title, date");
  });

  it.each([`"x='hello'"`, `"a=b"`])(
    "keeps the literal %s of a filter correction as the filter has it",
    (literal) => {
      const planned = planItemFilter(
        `title == ${literal} AND date.year > 2000`,
      );
      expect("code" in planned && planned.code).toBe("invalid-filter");
      if (!("code" in planned)) return;
      expect(readerFailureText(planned, READS.ready)).toBe(
        `${planned.message} Try: title == ${literal} && date.year > 2000`,
      );
    },
  );

  it("gives the field of a sort correction in shell form", () => {
    const text = readerFailureText(
      {
        code: "unsortable-field",
        message: "ENVELOPE-MESSAGE",
        hint: `Try: sort='[{"field":"date","direction":"desc"}]'`,
        suggestions: [`sort='[{"field":"date","direction":"desc"}]'`],
        location: { argument: "sort" },
      },
      READS.ready,
    );
    expect(text).toBe("ENVELOPE-MESSAGE Try: date");
  });
});
