import type { WorkbenchDocumentKind } from "#core/document/index.ts";
import type {
  TemplateRenderResult,
  RenderDiagnostic,
} from "#core/render/result.ts";

import type { WorkbenchReportContext } from "@zotlit/notes/core/template/render-report.ts";

export function arrivalResolved(
  diagnostic: RenderDiagnostic,
  {
    fresh,
    kind,
    result,
    context,
  }: {
    fresh: boolean;
    kind: WorkbenchDocumentKind;
    result: TemplateRenderResult | null;
    context: WorkbenchReportContext;
  },
): boolean {
  if (!fresh || !result) return false;
  const { report, part } = diagnostic;
  const annotationCheck =
    kind === "profile" &&
    (part === "annotation" || report?.context.root === "annotation");
  const output = annotationCheck
    ? result.annotation
    : kind === "profile"
      ? result.creationBody
      : kind === "citation"
        ? result.citation
        : result.partial;
  if (output === null) return false;
  if (
    result.diagnostics.some((diagnostic) =>
      annotationCheck
        ? diagnostic.part === "annotation"
        : diagnostic.part !== "annotation",
    )
  )
    return false;
  return !(
    (report?.context.document !== undefined &&
      report.context.document !== context.document) ||
    (report?.context.selection !== undefined &&
      report.context.selection !== context.selection) ||
    (report?.context.root !== undefined &&
      report.context.root !== context.root &&
      !(report.context.root === "annotation" && result.annotation !== null)) ||
    (report?.context.selection === undefined &&
      report?.identity.snapshotRevision &&
      report.identity.snapshotRevision !== result.snapshotRevision) ||
    (report?.identity.annotationId !== undefined &&
      report.identity.annotationId !== result.annotationId) ||
    (annotationCheck && result.annotation === null)
  );
}
