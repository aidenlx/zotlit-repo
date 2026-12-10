import { describe, expect, it } from "vitest";

import type { ReportText } from "./render-report.ts";
import {
  AttemptData,
  captureRenderReport,
  engineEvidence,
  formatRenderReport,
} from "./render-report.ts";

describe("ReportText", () => {
  it("takes no template data, engine text or text built from them", () => {
    const title = "An item title";
    const evidence = engineEvidence(new Error(title), AttemptData.none);
    // @ts-expect-error Template data is a plain string: only a mint of render-report.ts makes ReportText.
    const fromData: ReportText = title;
    // @ts-expect-error Engine text goes into the report only through the mask.
    const fromEngine: ReportText = evidence.message;
    // @ts-expect-error A cause chain is engine text too.
    const fromCause: ReportText = evidence.causes?.[0];
    // @ts-expect-error Concatenation gives a plain string.
    const joined: ReportText = `Title: ${title}`;
    expect([fromData, fromEngine, fromCause, joined]).toHaveLength(4);
  });

  it("keeps the template data an attempt read out of serialized evidence", () => {
    const read = AttemptData.of({
      roots: [{ title: "Private title" }],
      source: "",
    });
    expect(
      JSON.stringify(engineEvidence(new Error("failed"), read)),
    ).not.toContain("Private title");
  });

  it("keeps engine text out of a report whose evidence lost its read", () => {
    const report = captureRenderReport({
      diagnostic: {
        code: "render-error",
        evidence: engineEvidence(
          new Error("Private title"),
          AttemptData.of({ roots: [], source: "" }),
        ),
      },
      identity: { sourceRevision: "a", snapshotRevision: "b" },
      trigger: "explicit",
      sequence: 1,
      capturedAt: "2026-12-10T00:00:00Z",
      context: {},
    });
    expect(formatRenderReport(report)).toContain("Private title");
    const copied = JSON.parse(JSON.stringify(report)) as typeof report;
    expect(formatRenderReport(copied)).not.toContain("Private title");
  });
});
