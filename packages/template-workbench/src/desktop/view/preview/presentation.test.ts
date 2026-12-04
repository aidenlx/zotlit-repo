import { expect, it } from "vitest";

import {
  previewSheet,
  previewMarkdownContext,
  previewMarkdownSource,
} from "./presentation.ts";

import { emptyRender } from "#core/render/index.ts";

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
