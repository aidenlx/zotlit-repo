import { expect, it } from "vitest";

import { writeFailureMessage, writeFailureReason } from "./write.ts";

const NOW = Temporal.Instant.from("2026-09-16T15:52:21Z");

it("does not say that an edit was lost when no answer came from Zotero", () => {
  const failure = { kind: "unknown-outcome" } as const;
  expect(writeFailureMessage(failure, NOW)).toBe(
    writeFailureReason(failure, NOW),
  );
});
