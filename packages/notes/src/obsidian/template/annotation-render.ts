import {
  buildAnnotationsTemplateData,
  withAnnotationCitation,
} from "@zotlit/db";
import type {
  AnnotationResolvers,
  AnnotationSources,
  AnnotationTemplateContext,
  CiteRef,
  CitationVariant,
  TemplateAnnotation,
  TemplateParentItemData,
} from "@zotlit/db";
import { creatorSummary } from "@zotlit/plugin-kernel/item-summary.ts";

import type { PrintedZoteroFiles } from "./zotero-files.ts";

import { annotationCiteRefs } from "#obsidian/note-feature/annotation-citation.ts";

export const buildAnnotationResolvers = (
  files: PrintedZoteroFiles,
): AnnotationResolvers => ({
  ...files.resolvers,
  authorsShort: creatorSummary,
});

interface AnnotationRenderers {
  render(name: "annotation", data: AnnotationTemplateContext): string;
  renderCitation(refs: readonly CiteRef[], variant: CitationVariant): string;
}

interface RenderAnnotationsOptions {
  template: AnnotationRenderers;
  files: PrintedZoteroFiles;
  renderAnnotation?: (data: AnnotationTemplateContext) => string;
}

export function renderAnnotationSources(
  sources: AnnotationSources,
  options: RenderAnnotationsOptions,
): Map<string, string> {
  const dataByKey = buildAnnotationsTemplateData(
    sources,
    buildAnnotationResolvers(options.files),
  );
  return renderTemplateData(dataByKey, options);
}

function renderTemplateData(
  dataByKey: ReadonlyMap<string, TemplateAnnotation>,
  options: RenderAnnotationsOptions,
): Map<string, string> {
  const result = new Map<string, string>();
  for (const [key, data] of dataByKey) {
    const root = withAnnotationCitation(data, () =>
      annotationCitation(data.parentItem, data.pageLabel, options.template),
    );
    result.set(
      key,
      options.renderAnnotation?.(root) ??
        options.template.render("annotation", root),
    );
  }
  return result;
}

export function annotationCitation(
  parentItem: TemplateParentItemData | null,
  pageLabel: string | null,
  template: Pick<AnnotationRenderers, "renderCitation">,
): string | null {
  const refs = annotationCiteRefs(parentItem, pageLabel);
  return refs && template.renderCitation(refs, "main");
}
