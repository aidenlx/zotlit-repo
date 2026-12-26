import { expect, it } from "vitest";

import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";

import { failureLine } from "./failure-line.ts";

it.each([
  ["database-error", true],
  ["online-read-busy", true],
  ["output-error", true],
  ["result-too-large", false],
  ["online-result-too-large", false],
  ["online-record-too-large", false],
  ["online-request-too-large", false],
  ["query-time-limit", false],
  ["query-memory-limit", false],
] as const)("offers a new try after %s: %s", (code, retry) => {
  const library = { state: "ready", dbFileMissing: false } as const;
  expect(failureLine(code, library).retry).toBe(retry);
});

it("names the Resource Pack when the library has no worker because of it", () => {
  const pack = { kind: "pack-outdated" } as const;
  const library = {
    state: "degraded",
    dbFileMissing: false,
    error: { pack },
  } as const;
  expect(failureLine("source-unavailable", library).text).toBe(
    packStatusSentence("core", pack),
  );
});
