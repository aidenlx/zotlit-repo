import type { PreviewMode } from "#obsidian/workbench-ui/model.ts";
import { expect, it } from "vitest";

import {
  previewedMode,
  previewSheet,
  previewMarkdownContext,
  previewMarkdownSource,
} from "./presentation.ts";

import { emptyRender } from "#core/render/index.ts";
import { shownRender } from "#obsidian/workbench-ui/result-column.tsx";

it.each([
  ["note", "notes/current.md"],
  ["annotation", "notes/previous.md"],
] as const)(
  "uses the %s source path for identical Markdown",
  (surface, path) => {
    const markdown = "Identical note and highlight";
    const result = {
      ...emptyRender({ sourceRevision: "second", snapshotRevision: "paper" }),
      creationBody: markdown,
      annotation: markdown,
      sourcePath: "notes/current.md",
      annotationSourcePath: "notes/previous.md",
      citations: [],
      annotationCitations: [],
    };
    expect(previewMarkdownContext(surface, markdown, result).sourcePath).toBe(
      path,
    );
  },
);

it("names the note whose text the Preview shows", () => {
  const rendered = (previewMode: PreviewMode, sourcePath: string) => ({
    ...emptyRender({
      previewMode,
      sourceRevision: "first",
      snapshotRevision: "paper",
    }),
    creationBody: "# A study",
    sourcePath,
    citations: [],
    annotationCitations: [],
  });
  type Render = ReturnType<typeof rendered>;
  const label = (
    mode: PreviewMode,
    result: Render | null,
    retained: Render | null = null,
  ) =>
    previewedMode(
      mode,
      shownRender({ result, retained, mode: "note", staleReason: null }),
    );
  const updated = rendered("update", "notes/study.md");
  const noNote = rendered("update", "");
  const refused = {
    ...updated,
    diagnostics: [{ code: "property-error" as const, message: "Refused" }],
  };
  expect(label("update", updated)).toBe("update");
  expect(label("update", noNote)).toBe("create");
  expect(label("update", refused, noNote)).toBe("create");
  expect(label("create", refused)).toBe("create");
  expect(label("update", null)).toBe("update");
  expect(label("update", rendered("create", "notes/study.md"))).toBe("create");
  expect(label("create", updated)).toBe("update");
});

it("shows the render's frontmatter above its Markdown, including when the body is empty", () => {
  expect(previewMarkdownSource("# A study\n", "title: A study\n")).toBe(
    "---\ntitle: A study\n---\n# A study\n",
  );
  expect(previewMarkdownSource("", "title: A study\n")).toBe(
    "---\ntitle: A study\n---\n",
  );
  expect(previewMarkdownSource(" \n", null)).toBeNull();
  expect(previewMarkdownSource("# A study\n", null)).toBe("# A study\n");
});

it("keeps supplied properties on an empty sheet and omits missing properties", () => {
  const title = { key: "title", value: "A study", missing: false, position: 1 };
  const missing = { ...title, missing: true };
  expect(previewSheet(" \n", [missing])).toEqual({
    present: [],
    blank: true,
    empty: true,
  });
  expect(previewSheet("", [missing, title])).toEqual({
    present: [title],
    blank: true,
    empty: false,
  });
  expect(previewSheet("Text", [])).toEqual({
    present: [],
    blank: false,
    empty: false,
  });
});
