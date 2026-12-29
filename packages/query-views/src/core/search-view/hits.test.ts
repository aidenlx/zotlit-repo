import { expect, it } from "vitest";

import { wholePage } from "@zotlit/shared/anchor";

import { hitLinkLabel } from "./hits.ts";
import type { Hit } from "./model.ts";
import { pageText } from "./presentation.ts";

const PAPER = { title: { text: "Ten Simple <i>Rules</i>", ranges: [] } };
const PAGE = {
  kind: "page",
  key: "RGRPDF24#6",
  text: { text: "…for the rats move slowly at night", ranges: [[9, 20]] },
  pageLabel: "705",
  pageIndex: 6,
  attachmentKey: "RGRPDF24",
  anchor: wholePage(6),
  isGarbled: false,
  isWithoutFile: false,
} satisfies Hit;
const ANNOTATION = {
  kind: "annotation",
  key: "FDRFQ7C2",
  type: "image",
  color: null,
  colorName: null,
  text: { text: "", ranges: [] },
  comment: { text: "See H<sub>2</sub>O", ranges: [] },
  pageLabel: "2",
  pageIndex: 1,
  attachmentKey: "RGRPDF24",
} satisfies Hit;

it.for<[what: string, hit: Hit, label: string]>([
  [
    "a page: its printed number, and the text from the first word found",
    PAGE,
    `${pageText("705")} · rats move slowly at night`,
  ],
  [
    "a page that prints no number: its place in the file",
    { ...PAGE, pageLabel: null },
    "PDF page 7 · rats move slowly at night",
  ],
  [
    "an annotation with no quote: its comment, with no tags",
    ANNOTATION,
    `${pageText("2")} · See H2O`,
  ],
  [
    "an annotation with no words and no page: what it is",
    { ...ANNOTATION, comment: { text: "", ranges: [] }, pageLabel: null },
    "Annotation",
  ],
  [
    "an abstract: the title of the paper",
    { kind: "abstract", key: "A", text: { text: "rats", ranges: [] } },
    "Ten Simple Rules",
  ],
])("labels the link of %s", ([, hit, label]) => {
  expect(hitLinkLabel(PAPER, hit)).toBe(label);
});
