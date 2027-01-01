import book from "@zotlit/notes/core/template-preview/samples/generated/book.json" with { type: "json" };
import conferencePaper from "@zotlit/notes/core/template-preview/samples/generated/conference-paper.json" with { type: "json" };
import journalArticle from "@zotlit/notes/core/template-preview/samples/generated/journal-article.json" with { type: "json" };
import thesis from "@zotlit/notes/core/template-preview/samples/generated/thesis.json" with { type: "json" };
import { removedTemplateField } from "@zotlit/notes/core/template/errors.ts";
import { renderFailureSpan } from "@zotlit/notes/core/template/render-failure.ts";
import type { RenderCallerSource } from "@zotlit/notes/core/template/render-failure.ts";
import {
  engineEvidence,
  errorChain,
} from "@zotlit/notes/core/template/render-report.ts";
import type { ManagedFrontmatterEntry } from "@zotlit/templates/facade";
import { FrontmatterJsonEError } from "@zotlit/templates/frontmatter";
import type { ManagedFrontmatterEvaluationError } from "@zotlit/templates/frontmatter";
import type { ItemSnapshot } from "@zotlit/zotero-reads/contract/snapshot/types.ts";

import { renderFailureDiagnosticWithCallSite } from "./call-attribution.ts";
import type { RenderDiagnostic, SliceSite } from "./result.ts";

export {
  CITATION_EXAMPLE_IDS,
  CITATION_EXAMPLE_ITEM,
  citationExampleData,
  DEFAULT_CITATION_EXAMPLE,
  isCitationExampleId,
  sampleItemCitation,
} from "@zotlit/notes/core/template-preview/citation-examples.ts";
export type { CitationExampleId } from "@zotlit/notes/core/template-preview/citation-examples.ts";
export { DEFAULT_PROFILE_SOURCE } from "./default-profile.ts";
export {
  DEFAULT_PARTIAL_CONTEXT,
  isPartialContext,
  PARTIAL_CONTEXTS,
} from "@zotlit/notes/core/template-preview/partial-preview.ts";
export type {
  PartialChoice,
  PartialContext,
  PartialPreviewSelection,
} from "@zotlit/notes/core/template-preview/partial-preview.ts";
export {
  captureRenderReport,
  engineEvidence,
  formatRenderReport,
} from "@zotlit/notes/core/template/render-report.ts";
export type { WorkbenchReportContext } from "@zotlit/notes/core/template/render-report.ts";
export {
  blockingDiagnostics,
  emptyRender,
  failedRender,
  renderFailed,
  retainOutputs,
  templateSourceRevision,
  renderIdentity,
} from "./result.ts";
export type {
  TemplateRenderResult,
  RenderDiagnostic,
  RenderedProperty,
  RenderedRange,
} from "./result.ts";
export { renderFailureDiagnosticWithCallSite } from "./call-attribution.ts";
export { currentSliceSite } from "./locate.ts";
export type { RenderCallerSource } from "@zotlit/notes/core/template/render-failure.ts";
export type { RenderRequest } from "./request.ts";
export { restoreTemplateData } from "@zotlit/notes/core/template-preview/restore-template-data.ts";
export { SAMPLE_ANNOTATIONS } from "@zotlit/notes/core/template-preview/sample-annotations.ts";
export type { AnnotationExample } from "@zotlit/notes/core/template-preview/sample-annotations.ts";

const SAMPLE_SNAPSHOTS: readonly object[] = [
  journalArticle,
  conferencePaper,
  book,
  thesis,
];

export const SAMPLE_ITEMS = SAMPLE_SNAPSHOTS as readonly ItemSnapshot[];

export function filenameErrorDiagnostic(
  error: unknown,
  caller: RenderCallerSource,
): RenderDiagnostic {
  const {
    sourceSite: _read,
    callSite: _called,
    ...attributed
  } = renderFailureDiagnosticWithCallSite(error, caller);
  const site = renderFailureSpan(error);
  return {
    ...attributed,
    ...(site === undefined ? {} : { sliceSite: site }),
    evidence: engineEvidence(error, caller),
    part: "filename",
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function propertyErrorDiagnostic(
  { key, position, error }: ManagedFrontmatterEvaluationError,
  authored: ManagedFrontmatterEntry | undefined,
): RenderDiagnostic & { readonly position: number } {
  const site = entrySite(error, authored);
  const removed = removedTemplateField(error);
  return {
    code: "property-error",
    message: errorMessage(error),
    evidence: engineEvidence(error),
    params: {
      key,
      detail: engineClause(error),
      ...(removed && {
        field: removed.field,
        replacement: removed.replacement,
      }),
    },
    part: "properties",
    position,
    ...(site === undefined ? {} : { sliceSite: site }),
  };
}

function engineClause(error: unknown): string {
  return errorMessage(errorChain(error).at(-1) ?? error);
}

function entrySite(
  error: unknown,
  authored: ManagedFrontmatterEntry | undefined,
): SliceSite | undefined {
  const chain = errorChain(error);
  const path = chain.find(
    (link): link is FrontmatterJsonEError =>
      link instanceof FrontmatterJsonEError && link.path !== undefined,
  )?.path;
  if (path !== undefined && authored !== undefined && "value" in authored) {
    const source = authoredAt(authored.value, path);
    if (source !== undefined) return { kind: "path", path, source };
  }
  return renderFailureSpan(error);
}

function authoredAt(
  value: unknown,
  path: readonly (string | number)[],
): string | undefined {
  let node = value;
  for (const segment of path) {
    if (node === null || typeof node !== "object") return undefined;
    if (!Array.isArray(node) && Object.keys(node).some(isOperatorKey))
      return undefined;
    node = (node as Record<string | number, unknown>)[segment];
    if (node === undefined) return undefined;
  }
  return JSON.stringify(node);
}

function isOperatorKey(key: string): boolean {
  return key.startsWith("$") && !key.startsWith("$$");
}
