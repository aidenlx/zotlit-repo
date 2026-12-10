import { describe, expect, it } from "vitest";

import type { ReportText } from "./render-report.ts";
import {
  AttemptData,
  captureRenderReport,
  engineEvidence,
  formatRenderReport,
  joinReport,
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

  it("makes every line of the report ReportText", () => {
    const title = "An item title";
    const evidence = engineEvidence(new Error(title), AttemptData.none);
    // @ts-expect-error A raw engine message is not a line of the report.
    expect(joinReport([evidence.message])).toBe(title);
    // @ts-expect-error A line built from template data is not ReportText.
    expect(joinReport([`Title: ${title}`])).toBe(`Title: ${title}`);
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

  it("keeps the source excerpt when the attempt's data is out of reach", () => {
    const context = "1| {{ zt.title\n         ^";
    const text = formatRenderReport(
      captureRenderReport({
        diagnostic: {
          code: "liquid-syntax-error",
          evidence: engineEvidence(
            Object.assign(new Error("Private title"), { context }),
            AttemptData.unknown,
          ),
        },
        identity: { sourceRevision: "a", snapshotRevision: "b" },
        trigger: "explicit",
        sequence: 1,
        capturedAt: "2026-12-10T00:00:00Z",
        context: {},
      }),
    );
    expect(text).toContain(`Source excerpt:\n${context}`);
    expect(text).not.toContain("Private title");
    expect(text).toContain("Read it in full in the Problems area");
  });
});
