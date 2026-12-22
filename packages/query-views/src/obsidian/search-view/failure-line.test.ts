import { describe, expect, it } from "vitest";

import { failureLine } from "./failure-line.ts";

const READY = { state: "ready", dbFileMissing: false } as const;

describe("failureLine", () => {
  it("opens the settings row that can fix the failure, and none for a failure that no setting fixes", () => {
    const row = (...failure: Parameters<typeof failureLine>) =>
      failureLine(...failure).row;
    expect([
      row("source-unavailable", { state: "ready", dbFileMissing: true }),
      row("database-error", READY),
      row("no-library-available", READY),
      row("source-unavailable", { state: "loading", dbFileMissing: false }),
      row("query-time-limit", READY),
    ]).toEqual([
      "settings_library_source",
      "settings_library_source",
      "settings_library_scope",
      null,
      null,
    ]);
  });
});
