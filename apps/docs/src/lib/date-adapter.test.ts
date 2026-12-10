import { describe, expect, it } from "vitest";

import { feedDate, lastCommitDay } from "./date-adapter.ts";

const page = (lastModified?: Date) => ({
  data: { load: () => Promise.resolve({ lastModified }) },
});

describe("date adapter", () => {
  it("gives the UTC day of the last commit", async () => {
    await expect(
      lastCommitDay(page(new Date("2026-10-11T23:30:00-02:00"))),
    ).resolves.toBe("2026-10-12");
    await expect(
      lastCommitDay(page(new Date("2026-10-11T00:00:00Z"))),
    ).resolves.toBe("2026-10-11");
  });

  it("gives no day for a page without a commit", async () => {
    await expect(lastCommitDay(page())).resolves.toBeUndefined();
  });

  it("dates a feed item at UTC midnight of its day", () => {
    expect(feedDate("2026-10-11").toISOString()).toBe(
      "2026-10-11T00:00:00.000Z",
    );
    expect(feedDate("2026-10-11").toUTCString()).toBe(
      "Sun, 11 Oct 2026 00:00:00 GMT",
    );
  });
});
