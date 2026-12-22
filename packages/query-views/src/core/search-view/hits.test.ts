import { describe, expect, it } from "vitest";

import { annotationLines } from "./hits.ts";
import type { Hit } from "./model.ts";

type AnnotationHit = Extract<Hit, { kind: "annotation" }>;

const annotation = (over: Partial<AnnotationHit>): AnnotationHit => ({
  kind: "annotation",
  key: "ANN22222",
  color: "#ffd400",
  colorName: "yellow",
  text: { text: "attention moves", ranges: [[0, 9]] },
  comment: { text: "", ranges: [] },
  pageLabel: "26",
  pageIndex: 25,
  attachmentKey: "PDF22222",
  ...over,
});

describe("annotationLines", () => {
  it("shows the text with the comment below it, and the comment alone when the annotation has no text", () => {
    const comment = {
      text: "Key result",
      ranges: [[0, 3]] as [number, number][],
    };
    expect(annotationLines(annotation({ comment }))).toEqual({
      first: { text: "attention moves", ranges: [[0, 9]] },
      firstIsComment: false,
      comment,
    });
    expect(annotationLines(annotation({}))).toMatchObject({ comment: null });
    expect(
      annotationLines(annotation({ text: { text: " ", ranges: [] }, comment })),
    ).toEqual({ first: comment, firstIsComment: true, comment: null });
  });
});
