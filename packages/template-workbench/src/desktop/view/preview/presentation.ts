import type { RenderedProperty } from "#core/render/index.ts";
import type { WorkbenchMarkdownProps } from "#obsidian/workbench-ui/index.tsx";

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
        : citations.filter(
            ({ start }) => start >= offset && start < offset + markdown.length,
          );
  }
  return { sourcePath, citations };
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
