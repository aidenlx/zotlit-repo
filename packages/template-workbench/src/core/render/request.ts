import type { CitationPreviewSelection } from "@zotlit/notes/core/template-preview/citation-examples.ts";
import type { PartialPreviewSelection } from "@zotlit/notes/core/template-preview/partial-preview.ts";
import type { AnnotationExample } from "@zotlit/notes/core/template-preview/sample-annotations.ts";
import type { JavaScriptConsent } from "@zotlit/templates/facade";
import { AttemptData } from "@zotlit/notes/core/template/render-report.ts";
import type { ItemSnapshot } from "@zotlit/zotero-reads/contract/snapshot/types.ts";

export interface RenderOptions {
  readonly mode?: "create" | "update";
  readonly annotation?: AnnotationExample;
  readonly citation?: CitationPreviewSelection;
  readonly partial?: PartialPreviewSelection;
  /** Without it the preview compiles no Eta template and runs no JavaScript field. */
  readonly javascript?: JavaScriptConsent;
}

export interface RenderRequest extends RenderOptions {
  readonly source: string;
  readonly snapshot: ItemSnapshot;
}

/** The template data that a render of this request reads: the selected Item and Annotation. */
export function requestData(request: RenderRequest): AttemptData {
  return AttemptData.of({
    roots: [request.snapshot.roots, request.annotation?.root],
    source: request.source,
  });
}
