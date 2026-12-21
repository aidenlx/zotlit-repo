import { describe, expect, it } from "vitest";

import { batchProfileSummaryData } from "./batch-profile-summary.ts";

describe("batch Profile summary", () => {
  it.each([
    { cancelled: false, aborted: false, phase: "completed" },
    {
      cancelled: true,
      aborted: false,
      phase: "cancelled",
    },
    {
      cancelled: true,
      aborted: true,
      phase: "aborted",
    },
  ])(
    "reports an empty run with cancelled=$cancelled and aborted=$aborted",
    ({ cancelled, aborted, phase }) => {
      expect(
        batchProfileSummaryData(
          { created: 0, updated: 0, failed: 0, skipped: 0, cancelled },
          {
            profiles: [],
            cancelled,
            aborted,
          },
        ),
      ).toEqual({
        phase,
        created: [],
        updated: [],
        failed: 0,
        skipped: 0,
        kept: 0,
        notFound: 0,
      });
    },
  );

  it("names successful Profile groups and keeps failure, skip, kept, and missing counts separate", () => {
    expect(
      batchProfileSummaryData(
        { created: 3, updated: 5, failed: 2, skipped: 1, cancelled: false },
        {
          profiles: [
            { label: "Articles", created: 3, updated: 4 },
            { label: "Default", created: 0, updated: 1 },
            { label: "Books", created: 0, updated: 0 },
          ],
          kept: 6,
          notFound: 7,
          cancelled: false,
          aborted: false,
        },
      ),
    ).toEqual({
      phase: "completed",
      created: [{ count: 3, label: "Articles" }],
      updated: [
        { count: 4, label: "Articles" },
        { count: 1, label: "Default" },
      ],
      failed: 2,
      skipped: 1,
      kept: 6,
      notFound: 7,
    });
  });
});
