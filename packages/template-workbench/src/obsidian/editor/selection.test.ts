import { expect, it } from "vitest";

import { selectionName } from "./selection.tsx";

import { SAMPLE_ITEMS } from "#core/render/index.ts";
import {
  annotationOption,
  annotationSamples,
} from "#obsidian/workbench-ui/index.tsx";

const paper = SAMPLE_ITEMS.find((item) => item.roots.annotations.length > 0)!;
const [root] = paper.roots.annotations;

it("names an annotation with its text as Zotero shows it", () => {
  const { example } = annotationSamples(
    {
      ...paper,
      roots: {
        ...paper.roots,
        annotations: [
          { ...root, text: "_E_ List&lt;String> US\\$5", comment: "a&lt;b" },
        ],
      },
      annotationTexts: {
        [root!.key as string]: { text: "E List<String> US$5", comment: "a<b" },
      },
    },
    null,
  );
  const { label, description } = annotationOption(example);
  expect(label).toBe("Highlight: E List<String> US$5");
  expect(description).toContain("a<b");
  expect(
    selectionName({ item: null, annotation: example, annotationMode: true }),
  ).toContain("E List<String> US$5");
});
