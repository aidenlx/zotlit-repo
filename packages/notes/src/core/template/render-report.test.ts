import { describe, expect, expectTypeOf, it } from "vitest";

import { parseTemplateSource } from "@zotlit/templates/template-parse";

import type {
  PublicEvidence,
  PublicRenderReport,
  ReportText,
} from "./render-report.ts";
import {
  captureRenderReport,
  engineEvidence,
  formatRenderReport,
  joinReport,
} from "./render-report.ts";

const title = "An item title";

function reportOf(error: unknown) {
  return captureRenderReport({
    diagnostic: {
      code: "render-error",
      evidence: engineEvidence(error),
    },
    identity: { sourceRevision: "a", snapshotRevision: "b" },
    trigger: "explicit",
    sequence: 1,
    capturedAt: "2026-12-10T00:00:00Z",
    context: {},
  });
}

describe("the copied report", () => {
  it("takes no raw engine text by type", () => {
    const evidence = engineEvidence(new Error(title));
    // @ts-expect-error Template data is a plain string: only a mint of render-report.ts makes ReportText.
    const fromData: ReportText = title;
    // @ts-expect-error A raw engine message is not a line of the report.
    expect(joinReport([evidence.message])).toBe(title);
    // @ts-expect-error A line built from template data is not ReportText.
    expect(joinReport([`Title: ${title}`])).toBe(`Title: ${title}`);
    const leak: PublicEvidence = {
      classes: [],
      // @ts-expect-error The public part holds no raw engine message.
      message: evidence.message,
    };
    // The copied report reads only the public part of a report.
    expectTypeOf<PublicRenderReport>().not.toHaveProperty("evidence");
    expect([fromData, leak]).toHaveLength(2);
  });

  it("prints no engine text of a runtime failure", () => {
    const error = Object.assign(
      new Error(title, { cause: new TypeError(title) }),
      { context: title, templateName: title },
    );
    const text = formatRenderReport(reportOf(error));
    expect(text).not.toContain(title);
    expect(text).toContain("Engine name: Error");
    expect(text).toContain("Cause:\nTypeError");
  });

  it("prints the same text from a JSON copy of the report", () => {
    const report = reportOf(new Error(title));
    const copied = JSON.parse(JSON.stringify(report)) as typeof report;
    expect(formatRenderReport(copied)).toBe(formatRenderReport(report));
  });

  it("names a calling template by its file name only", () => {
    const error = Object.assign(new Error(title), {
      documentPath: "Research/Secret seminar/Partial.md",
    });
    const text = formatRenderReport(reportOf(error));
    expect(text).toContain("Calling template: Partial.md");
    expect(text).not.toContain("Secret seminar");
  });

  function recorded(name: string): unknown {
    try {
      parseTemplateSource({ source: "{{ x", name }, () => {
        throw new Error("the parser's own words");
      });
    } catch (error) {
      return error;
    }
    return undefined;
  }

  it("prints the message of the recorded error itself only", () => {
    const error = recorded("note");
    expect(formatRenderReport(reportOf(error))).toContain(
      "Engine message:\nthe parser's own words",
    );
    const wrapped = new Error(title, { cause: error });
    expect(formatRenderReport(reportOf(wrapped))).not.toContain(
      "the parser's own words",
    );
  });

  it("names a recorded template only when the template source writes it", () => {
    const text = formatRenderReport(reportOf(recorded("Secret partial")));
    expect(text).toContain("[a template name from your data]");
    expect(text).not.toContain("Secret partial");
  });
});
