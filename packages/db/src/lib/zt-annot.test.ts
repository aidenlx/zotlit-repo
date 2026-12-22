import { describe, expect, it } from "vitest";

import type {
  AnnotationPosition,
  AnnotationPositionRaw,
} from "./zt-annot-pos.ts";
import { parseAnnotationPosition } from "./zt-annot-pos.ts";
import { annotationTypeToName } from "./zt-annot.ts";

describe("parseAnnotationPosition", () => {
  it.each<[string, [AnnotationPositionRaw, string], AnnotationPosition]>([
    [
      "PDF rectangles",
      [{ pageIndex: 2, rects: [[1, 2, 3, 4]] }, "application/pdf"],
      { kind: "pdf-rects", pageIndex: 2, rects: [[1, 2, 3, 4]] },
    ],
    [
      "PDF rectangles that go on to the next page",
      [
        { pageIndex: 2, rects: [[1, 2, 3, 4]], nextPageRects: [[5, 6, 7, 8]] },
        "application/pdf",
      ],
      {
        kind: "pdf-rects",
        pageIndex: 2,
        rects: [[1, 2, 3, 4]],
        nextPageRects: [[5, 6, 7, 8]],
      },
    ],
    [
      "PDF ink",
      [{ pageIndex: 3, width: 2, paths: [[1, 2, 3, 4]] }, "application/pdf"],
      { kind: "pdf-ink", pageIndex: 3, width: 2, paths: [[1, 2, 3, 4]] },
    ],
    [
      "PDF text",
      [
        { pageIndex: 4, rects: [[10, 20, 30, 40]], fontSize: 14, rotation: 90 },
        "application/pdf",
      ],
      {
        kind: "pdf-text",
        pageIndex: 4,
        rects: [[10, 20, 30, 40]],
        fontSize: 14,
        rotation: 90,
      },
    ],
    [
      "an EPUB CFI",
      [
        {
          type: "FragmentSelector",
          conformsTo: "http://www.idpf.org/epub/linking/cfi/epub-cfi.html",
          value: "epubcfi(/6/2!/4/2/10)",
        },
        "application/epub+zip",
      ],
      { kind: "epub-cfi", value: "epubcfi(/6/2!/4/2/10)" },
    ],
    [
      "a snapshot CSS selector",
      [
        { type: "CssSelector", value: "body > article:nth-child(1)" },
        "text/html",
      ],
      { kind: "snapshot-css", value: "body > article:nth-child(1)" },
    ],
    [
      "a snapshot CSS selector with a text range",
      [
        {
          type: "CssSelector",
          value: "#target",
          refinedBy: { type: "TextPositionSelector", start: 7, end: 19 },
        },
        "application/xhtml+xml",
      ],
      {
        kind: "snapshot-css",
        value: "#target",
        refinedBy: { start: 7, end: 19 },
      },
    ],
    [
      "a snapshot text range",
      [{ type: "TextPositionSelector", start: 12, end: 34 }, "text/html"],
      { kind: "snapshot-text", start: 12, end: 34 },
    ],
    [
      "a malformed position as unknown",
      [{ pageIndex: 1, rects: [[1, 2, 3]] }, "application/pdf"],
      { kind: "unknown", raw: { pageIndex: 1, rects: [[1, 2, 3]] } },
    ],
  ])("parses %s", (_name, [raw, contentType], position) => {
    expect(parseAnnotationPosition(raw, contentType)).toEqual(position);
  });
});

describe("annotationTypeToName", () => {
  it("names a known type, and keeps a row of an unknown type as unknown", () => {
    expect(annotationTypeToName(6)).toBe("text");
    expect(annotationTypeToName(99 as 1)).toBe("unknown");
  });
});
