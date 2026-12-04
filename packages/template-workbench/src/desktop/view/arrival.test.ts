import type { RenderDiagnostic } from "#core/render/result.ts";
import { expect, it } from "vitest";

import { captureRenderReport } from "@zotlit/notes/core/template/render-report.ts";

import { arrivalResolved } from "./arrival.ts";

import { emptyRender } from "#core/render/result.ts";

const identity = { sourceRevision: "old", snapshotRevision: "first" };
const diagnostic: RenderDiagnostic = {
  code: "missing-partial",
  part: "render",
  params: { name: "venue" },
};
const result = { ...emptyRender(identity), creationBody: "Repaired note" };
const context = { document: "templates/paper.md", root: "note" };
const input = { fresh: true, kind: "profile" as const, result, context };
const report = captureRenderReport({
  diagnostic,
  identity,
  trigger: "explicit",
  sequence: 0,
  capturedAt: "2026-09-13T00:00:00Z",
  context,
});
it("clears an incoming diagnostic only after a fresh successful render of the same document and snapshot", () => {
  const arrival = { ...diagnostic, report };
  expect(arrivalResolved(arrival, input)).toBe(true);
  expect(arrivalResolved(arrival, { ...input, fresh: false })).toBe(false);
  expect(arrivalResolved(arrival, { ...input, result: null })).toBe(false);
  expect(
    arrivalResolved(arrival, {
      ...input,
      context: { ...context, document: "other.md" },
    }),
  ).toBe(false);
  expect(
    arrivalResolved(arrival, {
      ...input,
      result: { ...result, snapshotRevision: "second" },
    }),
  ).toBe(false);
});
it("resolves an Annotation even when Properties still fail, and keeps a Note failure until Note output exists", () => {
  const annotation: RenderDiagnostic = {
    code: "render-error",
    part: "annotation",
  };
  expect(
    arrivalResolved(annotation, {
      ...input,
      result: {
        ...result,
        annotation: "Repaired annotation",
        diagnostics: [{ code: "property-error", part: "properties" }],
      },
    }),
  ).toBe(true);
  expect(
    arrivalResolved(diagnostic, {
      ...input,
      result: { ...result, creationBody: null, diagnostics: [annotation] },
    }),
  ).toBe(false);
  expect(
    arrivalResolved(annotation, {
      ...input,
      result: { ...result, annotation: "partial", diagnostics: [annotation] },
    }),
  ).toBe(false);
});
it("checks the output for the active document kind and the original selection", () => {
  expect(arrivalResolved(diagnostic, { ...input, kind: "citation" })).toBe(
    false,
  );
  expect(
    arrivalResolved(diagnostic, {
      ...input,
      kind: "citation",
      result: { ...result, citation: "cite" },
    }),
  ).toBe(true);
  expect(
    arrivalResolved(diagnostic, {
      ...input,
      kind: "partial",
      result: { ...result, partial: "body" },
    }),
  ).toBe(true);
  const arrival = {
    ...diagnostic,
    report: { ...report, context: { selection: "sample:book" } },
  };
  expect(arrivalResolved(arrival, input)).toBe(false);
  expect(
    arrivalResolved(arrival, {
      ...input,
      context: { ...context, selection: "sample:book" },
    }),
  ).toBe(true);
});
