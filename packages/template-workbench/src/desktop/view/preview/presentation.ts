import type { RenderedProperty } from "#core/render/index.ts";
import type { WorkbenchMarkdownProps } from "#obsidian/workbench-ui/index.tsx";
import type { PreviewMode } from "#obsidian/workbench-ui/model.ts";
import { Effect } from "effect";

import type { ElementInput } from "@zotlit/citations/worker/citation-index/scan-note.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";

import type { PreviewRenderResult } from "./render.ts";

export function previewMarkdownContext(
  surface: WorkbenchMarkdownProps["surface"],
  markdown: string,
  result: PreviewRenderResult | null,
) {
  const sourcePath =
    (surface === "annotation"
      ? (result?.annotationSourcePath ?? result?.sourcePath)
      : result?.sourcePath) ?? "";
  let citations =
    surface === "annotation"
      ? (result?.annotationCitations ?? [])
      : (result?.citations ?? []);
  if (result && surface !== "annotation" && markdown !== result.creationBody) {
    const offset = result.creationBody?.indexOf(markdown) ?? -1;
    citations =
      offset < 0
        ? []
        : citations
            .filter(
              ({ start }) =>
                start >= offset && start < offset + markdown.length,
            )
            .map((citation) => ({
              ...citation,
              start: citation.start - offset,
            }));
  }
  return {
    sourcePath,
    citations,
    ...(result?.parseElements && { parseElements: result.parseElements }),
  };
}

export function previewedMode(
  mode: PreviewMode,
  shown: PreviewRenderResult | null,
): PreviewMode {
  if (shown === null) return mode;
  const updatesExistingNote =
    shown.previewMode === "update" && shown.sourcePath !== "";
  return updatesExistingNote ? "update" : "create";
}

export function previewMarkdownSource(
  markdown: string,
  frontmatterBlock: string | null,
) {
  const frontmatter = frontmatterBlock ? `---\n${frontmatterBlock}---\n` : "";
  return !frontmatter && markdown.trim() === "" ? null : frontmatter + markdown;
}

export function previewSheet(
  markdown: string,
  properties: readonly RenderedProperty[],
) {
  const present = properties.filter(({ missing }) => !missing);
  const blank = markdown.trim() === "";
  return { present, blank, empty: blank && present.length === 0 };
}

export function logPreviewFailure(error: unknown) {
  Effect.runSyncWith(logServices)(
    Effect.logWarning("Draft Markdown rendering failed").pipe(
      Effect.annotateLogs({ error }),
      withLogCategory("views", "template-workbench", "preview"),
    ),
  );
}
export async function parsePreviewElement(
  parse: NonNullable<PreviewRenderResult["parseElements"]>,
  input: ElementInput,
) {
  const [groups] = await Effect.runPromiseWith(logServices)(parse([input]));
  return groups;
}
