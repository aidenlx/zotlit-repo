import { expect, it } from "vitest";

import { formatRenderReport } from "#core/render/index.ts";
import { captureProblemReport } from "#core/render/problem-report.ts";
it("prints a document problem with its message and offset", () => {
  const text = formatRenderReport(
    captureProblemReport({
      problem: {
        code: "bundled-partial",
        range: { from: 3, to: 9 },
        slice: "details",
      },
      message: "The manifest is not valid YAML.",
      source: "---\nid: x",
      capturedAt: "2026-12-10T00:00:00Z",
      context: {},
    }),
  );
  expect(text).toContain("Engine message:\nThe manifest is not valid YAML.");
  expect(text).toContain("Reported location: offset 3-9");
});
