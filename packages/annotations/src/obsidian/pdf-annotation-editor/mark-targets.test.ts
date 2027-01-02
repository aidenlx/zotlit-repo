import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import { describe, expect, it } from "vitest";

import { parseAnnotationPosition } from "@zotlit/db";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { PageBox } from "./hit-test.ts";
import { marksAtPoint, pagePointOf } from "./hit-test.ts";
import {
  forgetInterfaceFonts,
  groupAnnotationsByPage,
  interfaceFont,
  markTargets,
  withPosition,
} from "./render.ts";

import {
  annotation as record,
  viewport,
} from "#__fixtures__/pdf-annotation-editor.ts";

const RECT = [100, 700, 200, 720] as const;

const HIGHLIGHT = record("PUPR5FG5", "highlight", {
  pageIndex: 0,
  rects: [RECT],
});
const FIGURE = record("FDRFQ7C2", "image", {
  pageIndex: 0,
  rects: [[100, 300, 300, 500]],
});

it("removes a new mark refused by the library but keeps a saved mark with a refused edit", () => {
  const refused = {
    kind: "refused",
    refusal: { kind: "library-read-only" },
    wish: "save",
    mayHaveArrived: false,
  } as const;
  const grouped = groupAnnotationsByPage(
    [HIGHLIGHT, FIGURE],
    new Map([
      [HIGHLIGHT.key, { ...refused, onlyCopy: true }],
      [FIGURE.key, { ...refused, onlyCopy: false }],
    ]),
  );
  expect(grouped.get(0)?.map(({ annotation }) => annotation.key)).toEqual([
    FIGURE.key,
  ]);
});

it("places a spilled-over annotation on both of its pages", () => {
  const grouped = groupAnnotationsByPage([
    record("PUPR5FG5", "highlight", {
      pageIndex: 3,
      rects: [RECT],
      nextPageRects: [[100, 80, 200, 100]],
    }),
  ]);

  expect([...grouped.keys()].toSorted((a, b) => a - b)).toEqual([3, 4]);
  expect(grouped.get(4)?.[0]?.annotation.key).toBe("PUPR5FG5");
});

it("drops an annotation whose position is not a PDF position", () => {
  const grouped = groupAnnotationsByPage([
    {
      key: "EPUBMRK2",
      type: "highlight",
      color: "#ffd400",
      comment: null,
      text: null,
      parentKey: "EPUBBK23",
      pageLabel: null,
      sortIndex: "00000|000000|00000",
      tags: [],
      position: parseAnnotationPosition(
        { type: "FragmentSelector", value: "epubcfi(/6/4!/4/2)" },
        "application/epub+zip",
      ),
      version: null,
      lock: null,
    },
  ]);

  expect(grouped.size).toBe(0);
});

describe("the ink hit test", () => {
  const LOOP = [[100, 600, 200, 600, 200, 700, 100, 700, 100, 600]];

  const PAGE_BOX: PageBox = {
    left: 0,
    top: 0,
    width: 612,
    height: 792,
    unitWidth: 612,
    unitHeight: 792,
  };

  function clickedAt(
    records: readonly AnnotationRecord[],
    x: number,
    y: number,
  ): string[] {
    const at = pagePointOf(PAGE_BOX, { x, y })!;
    return marksAtPoint(
      markTargets(
        { viewport: viewport() },
        groupAnnotationsByPage(records).get(0) ?? [],
      ),
      at,
    );
  }

  const ink = (width: number, paths: number[][]) =>
    record("4PE492KU", "ink", { pageIndex: 0, width, paths });

  it("takes no click in the empty middle of a loop", () => {
    expect(clickedAt([ink(2, LOOP)], 150, 142)).toEqual([]);
    expect(clickedAt([ink(2, LOOP)], 150, 182)).toEqual([]);
  });

  it("takes a click closer than seven points to a thin stroke", () => {
    expect(clickedAt([ink(2, LOOP)], 150, 192)).toEqual(["4PE492KU"]);
    expect(clickedAt([ink(2, LOOP)], 150, 198.5)).toEqual(["4PE492KU"]);
    expect(clickedAt([ink(2, LOOP)], 150, 199)).toEqual([]);
  });

  it("reaches a wide pen's full width from its stroke", () => {
    expect(clickedAt([ink(30, LOOP)], 150, 221.5)).toEqual(["4PE492KU"]);
    expect(clickedAt([ink(30, LOOP)], 150, 222)).toEqual([]);
  });

  it("measures to the segments, so sparse points still take a click between them", () => {
    const turn = [[100, 600, 200, 600, 200, 700]];
    expect(clickedAt([ink(2, turn)], 150, 192)).toEqual(["4PE492KU"]);
  });

  it("takes a click on a single-point dot, and on straight ink with a flat box", () => {
    expect(clickedAt([ink(4, [[100, 600]])], 103, 195)).toEqual(["4PE492KU"]);
    expect(clickedAt([ink(4, [[100, 600]])], 100, 199)).toEqual([]);
    expect(clickedAt([ink(2, [[100, 600, 200, 600]])], 150, 196)).toEqual([
      "4PE492KU",
    ]);
  });
});

it("draws a proposed position in the mark's own place in its page's list", () => {
  const marks = groupAnnotationsByPage([FIGURE, HIGHLIGHT]);

  const proposed = withPosition(marks, "FDRFQ7C2", {
    kind: "pdf-rects",
    pageIndex: 0,
    rects: [[100, 280, 340, 500]],
  });

  expect(
    proposed.get(0)?.map(({ annotation, rects }) => [annotation.key, rects]),
  ).toEqual([
    ["FDRFQ7C2", [[100, 280, 340, 500]]],
    ["PUPR5FG5", [[...RECT]]],
  ]);
});

it("reads the interface font once per document, until the theme changes", () => {
  forgetInterfaceFonts();
  let fontFamily = "Inter";
  let reads = 0;
  const win = stubService<Window>("Window", {
    document: stubService<Document>("Document", {
      body: stubService<HTMLElement>("body", {}),
    }),
    getComputedStyle: () => {
      reads++;
      return stubService<CSSStyleDeclaration>("CSSStyleDeclaration", {
        fontFamily,
      });
    },
  });

  const first = interfaceFont(win);
  interfaceFont(win);
  expect(reads).toBe(1);

  fontFamily = "Lora";
  forgetInterfaceFonts();
  expect(interfaceFont(win).family).toBe("Lora");
  expect(first.family).toBe("Inter");
  expect(reads).toBe(2);
});
