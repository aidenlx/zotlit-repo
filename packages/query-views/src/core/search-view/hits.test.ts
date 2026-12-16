import { describe, expect, it } from "vitest";

import { annotationLines, hitLabel, hitName, matchesName } from "./hits.ts";
import type { Hit, Paper } from "./model.ts";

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

const ABSTRACT: Hit = {
  kind: "abstract",
  key: "PAPER222",
  text: { text: "…selective attention…", ranges: [[11, 20]] },
};

describe("hitName and hitLabel", () => {
  it("names the color and the page of an annotation for a screen reader, and shows the page at the end of its first line", () => {
    expect(hitName(annotation({}))).toBe("Yellow annotation, p.\u{a0}26");
    expect(hitName(annotation({ color: "#123456", pageLabel: null }))).toBe(
      "#123456 annotation",
    );
    expect(hitName(annotation({ color: null, pageLabel: null }))).toBe(
      "Annotation",
    );
    expect(hitLabel(annotation({ pageLabel: "12-13" }))).toBe("p.\u{a0}12–13");
    expect(hitLabel(annotation({ pageLabel: null }))).toBeNull();
  });

  it("labels an abstract hit as an abstract", () => {
    expect(hitName(ABSTRACT)).toBe("Abstract");
    expect(hitLabel(ABSTRACT)).toBe("Abstract");
  });

  it("labels a hit of a kind that the view does not know as a match", () => {
    const hit: Hit = { ...ABSTRACT, kind: "match" };
    expect(hitName(hit)).toBe("Match");
    expect(hitLabel(hit)).toBe("Match");
  });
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

describe("matchesName", () => {
  it("says the matches of a paper, as at least when the read was cut", () => {
    const paper = { matchCount: 4 } as Paper;
    expect(matchesName(paper, false)).toBe("4 matches in this paper");
    expect(matchesName({ matchCount: 1 } as Paper, false)).toBe(
      "1 match in this paper",
    );
    expect(matchesName(paper, true)).toBe("4 or more matches in this paper");
  });
});
