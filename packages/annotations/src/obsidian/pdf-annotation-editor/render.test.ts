// @vitest-environment happy-dom

import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

import { getDocument } from "@zotlit/pdfjs/lib";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { HANDLE_RADIUS } from "./geometry-edit.ts";
import { marksAtPoint } from "./hit-test.ts";
import type { MeasuredFont, OverlayPageView } from "./render.ts";
import {
  groupAnnotationsByPage,
  markTargets,
  renderAnnotationOverlay,
  renderLiveStroke,
  unitPointOf,
  unitsPerPixel,
} from "./render.ts";

import { annotation, viewport } from "#__fixtures__/pdf-annotation-editor.ts";

const OFFSET_BOX = [10, 20, 622, 812] as const;

const EXCERPT_CROP_BOX = [24, 36, 588, 756] as const;

const FIXTURE_COLORS: Record<string, string> = {
  PUPR5FG5: "#2ea8e5",
  K3JRFLFQ: "#ff6666",
  C94NJNYG: "#ffd400",
  FDRFQ7C2: "#ffd400",
  TYY6Z6ZF: "#5fb236",
  HRK7BG32: "#a28ae5",
};

const MONO: MeasuredFont = {
  family: "monospace",
  measure: (text, fontSize) => text.length * fontSize * 0.4,
};

const RECT = [100, 700, 200, 720] as const;

const ROTATIONS = [
  { rotation: 0, box: "612 792", mark: ["100", "72", "100", "20"] },
  { rotation: 90, box: "792 612", mark: ["700", "100", "20", "100"] },
  { rotation: 180, box: "612 792", mark: ["412", "700", "100", "20"] },
  { rotation: 270, box: "792 612", mark: ["72", "412", "20", "100"] },
] as const;

it.each(ROTATIONS)(
  "places a mark where PDF.js's own transform puts it at rotation $rotation",
  ({ rotation, box, mark }) => {
    const page = pageView(viewport({ rotation }));

    renderAnnotationOverlay(page, {
      font: MONO,
      annotations: pageAnnotations([highlight()]),
    });

    expect(overlayIn(page).getAttribute("viewBox")).toBe(`0 0 ${box}`);
    expect(overlayIn(page).getAttribute("preserveAspectRatio")).toBe("none");
    expect(rectOf(page, "PUPR5FG5")).toEqual(mark);
  },
);

it("carries the page's own `/UserUnit` into the page-unit box", () => {
  const page = pageView(viewport({ userUnit: 0.5 }));

  renderAnnotationOverlay(page, {
    font: MONO,
    annotations: pageAnnotations([highlight()]),
  });

  expect(overlayIn(page).getAttribute("viewBox")).toBe("0 0 306 396");
  expect(rectOf(page, "PUPR5FG5")).toEqual(["50", "36", "50", "10"]);
});

it.each([
  {
    userUnit: 2,
    box: [152, 112, 352, 192],
    fontSize: "20",
    baselines: ["132", "156"],
  },
  {
    userUnit: 1,
    box: [76, 56, 176, 96],
    fontSize: "10",
    baselines: ["66", "78"],
  },
])(
  "sizes saved text and its line spacing to the box at user unit $userUnit",
  ({ userUnit, box, fontSize, baselines }) => {
    const page = pageView(
      viewport({ box: EXCERPT_CROP_BOX, scale: 3, userUnit }),
    );
    const annotations = pageAnnotations([
      {
        ...record("HRK7BG32", "text", {
          pageIndex: 0,
          rects: [[100, 660, 200, 700]],
          fontSize: 10,
          rotation: 0,
        }),
        comment: "first\nsecond",
      },
    ]);

    renderAnnotationOverlay(page, { font: MONO, annotations });

    const mark = markIn(page, "HRK7BG32");
    expect({
      box: markTargets(page, annotations)[0]?.rects[0],
      fontSize: mark.getAttribute("font-size"),
      baselines: [...mark.querySelectorAll("tspan")].map((line) =>
        line.getAttribute("y"),
      ),
    }).toEqual({ box, fontSize, baselines });
  },
);

it("breaks saved text into the lines of its box width in the measured font, and draws them in that font", () => {
  const page = pageView();
  const measure = vi.fn(MONO.measure);
  const annotations = pageAnnotations([
    record("HRK7BG32", "text", {
      pageIndex: 0,
      rects: [[100, 660, 170, 700]],
      fontSize: 10,
      rotation: 0,
    }),
  ]);

  renderAnnotationOverlay(page, {
    font: { family: "Lora", measure },
    annotations,
  });

  const mark = markIn(page, "HRK7BG32");
  expect({
    family: mark.getAttribute("font-family"),
    lines: mark.querySelectorAll("tspan").length,
    sizes: [...new Set(measure.mock.calls.map(([, size]) => size))],
  }).toEqual({ family: "Lora", lines: 2, sizes: [10] });
});

it("measures from the page box's own origin rather than from zero", () => {
  const page = pageView(viewport({ box: OFFSET_BOX }));

  renderAnnotationOverlay(page, {
    font: MONO,
    annotations: pageAnnotations([highlight()]),
  });

  expect(overlayIn(page).getAttribute("viewBox")).toBe("0 0 612 792");
  expect(rectOf(page, "PUPR5FG5")).toEqual(["90", "92", "100", "20"]);
});

it("builds the same overlay at every zoom step", () => {
  const markup = (scale: number) => {
    const page = pageView(viewport({ scale }));
    renderAnnotationOverlay(page, {
      font: MONO,
      annotations: pageAnnotations([highlight()]),
    });
    return {
      viewBox: overlayIn(page).getAttribute("viewBox"),
      rect: rectOf(page, "PUPR5FG5"),
    };
  };

  const reference = markup(1);

  expect(reference.viewBox).toBe("0 0 612 792");
  for (const scale of [0.25, 0.5, 1.1, 2.5, 10]) {
    expect(markup(scale), `scale ${scale}`).toEqual(reference);
  }
});

it("divides the built viewport out when the seam offers no rebuild", () => {
  const built = viewport({ scale: 2 });
  const page = pageView({ ...built, clone: undefined });

  renderAnnotationOverlay(page, {
    font: MONO,
    annotations: pageAnnotations([highlight()]),
  });

  expect(overlayIn(page).getAttribute("viewBox")).toBe("0 0 612 792");
  expect(rectOf(page, "PUPR5FG5")).toEqual(["100", "72", "100", "20"]);
});

it("draws a spilled-over mark on the next page from that page's own rectangles", () => {
  const spilled = record("PUPR5FG5", "highlight", {
    pageIndex: 0,
    rects: [RECT],
    nextPageRects: [[100, 80, 200, 100]],
  });
  const first = pageView();
  const second = pageView();
  const annotations = groupAnnotationsByPage([spilled]);

  renderAnnotationOverlay(first, {
    font: MONO,
    annotations: annotations.get(0) ?? [],
  });
  renderAnnotationOverlay(second, {
    font: MONO,
    annotations: annotations.get(1) ?? [],
  });

  expect(rectOf(first, "PUPR5FG5")).toEqual(["100", "72", "100", "20"]);
  expect(rectOf(second, "PUPR5FG5")).toEqual(["100", "692", "100", "20"]);
});

it("sizes saved, pending, and live ink and its hit area on a double-size PDF page", async () => {
  const path = resolve(
    await getWorkspaceRoot(import.meta.dirname),
    "packages/scripts/lib/fixture/assets/excerpt-rendering/excerpt-rendering.pdf",
  );
  await using stack = new AsyncDisposableStack();
  const loading = stack.adopt(
    getDocument({ data: new Uint8Array(await readFile(path)) }),
    (task) => task.destroy(),
  );
  const pdfPage = await (await loading.promise).getPage(1);
  const page = pageView(pdfPage.getViewport({ scale: 3 }));
  const stroke = {
    pageIndex: 0,
    width: 6,
    paths: [[100, 700, 200, 700]],
    color: "#5fb236",
  };
  const annotations = pageAnnotations([record("TYY6Z6ZF", "ink", stroke)]);

  renderAnnotationOverlay(page, {
    font: MONO,
    annotations,
    pending: [{ ...stroke, id: 1 }],
    selected: new Set(["TYY6Z6ZF"]),
  });
  renderLiveStroke(page, stroke);

  const overlay = overlayIn(page);
  const pending = overlay.querySelector(`.${themeHook.pdfPendingStroke}`);
  const live = overlay.querySelector(`.${themeHook.pdfLiveStroke}`);
  const saved = markIn(page, "TYY6Z6ZF");
  const targets = markTargets(page, annotations);
  expect({
    viewBox: overlay.getAttribute("viewBox"),
    path: saved.getAttribute("d"),
    savedWidth: saved.getAttribute("stroke-width"),
    pendingWidth: pending?.getAttribute("stroke-width"),
    liveWidth: live?.getAttribute("stroke-width"),
    bounds: targets[0]?.rects[0],
    hits: marksAtPoint(targets, { point: { x: 252, y: 122 }, pad: 0 }),
  }).toEqual({
    viewBox: "0 0 1128 1440",
    path: "M 152 112 L 152 112 L 352 112",
    savedWidth: "12",
    pendingWidth: "12",
    liveWidth: "12",
    bounds: [146, 106, 358, 118],
    hits: ["TYY6Z6ZF"],
  });
});

it("draws nothing for a type whose stored position is not the shape it pairs with", () => {
  const page = pageView();

  renderAnnotationOverlay(page, {
    font: MONO,
    annotations: pageAnnotations([
      record("PUPR5FG5", "highlight", {
        pageIndex: 0,
        width: 2,
        paths: [[10, 20, 30, 40]],
      }),
    ]),
  });

  expect(page.div.childElementCount).toBe(0);
});

function figure(rect = [100, 300, 300, 500]): AnnotationRecord {
  return record("FDRFQ7C2", "image", { pageIndex: 0, rects: [rect] });
}

function handlesIn(page: OverlayPageView): Record<string, number[]> {
  return Object.fromEntries(
    [
      ...page.div.querySelectorAll<SVGElement>(
        `.${themeHook.pdfAnnotationHandle}`,
      ),
    ].map((handle): [string, number[]] => [
      handle.dataset.ztGrip!,
      ["x", "y", "width", "height"].map((name) =>
        round(handle.getAttribute(name)),
      ),
    ]),
  );
}

it("draws each Mark Handle where a press on it is measured, on a page turned a quarter turn", () => {
  const page = pageView(viewport({ rotation: 90, scale: 1.5 }));

  renderAnnotationOverlay(page, {
    font: MONO,
    annotations: pageAnnotations([figure()]),
    selected: new Set(["FDRFQ7C2"]),
    handles: true,
  });

  const side = 20 / 3;
  const around = ({ x, y }: { x: number; y: number }) =>
    [x - side / 2, y - side / 2, side, side].map((value) =>
      round(String(value)),
    );
  expect(handlesIn(page).br).toEqual(around({ x: 300, y: 300 }));
  expect(handlesIn(page).tl).toEqual(around({ x: 500, y: 100 }));
  expect(unitPointOf(page, [300, 300])).toEqual({ x: 300, y: 300 });
  expect(HANDLE_RADIUS * unitsPerPixel(page)).toBeCloseTo(side / 2, 9);
});

it("draws no Mark Handle while editing is not live, or off the selection", () => {
  const drawn = (options: {
    selected?: ReadonlySet<string>;
    handles?: boolean;
  }) => {
    const page = pageView();
    renderAnnotationOverlay(page, {
      font: MONO,
      annotations: pageAnnotations([figure(), highlight()]),
      ...options,
    });
    return {
      handles: Object.keys(handlesIn(page)),
      body: markIn(page, "FDRFQ7C2").dataset.ztGrip,
    };
  };

  expect(drawn({ selected: new Set(["FDRFQ7C2"]) })).toEqual({
    handles: [],
    body: undefined,
  });
  expect(drawn({ handles: true })).toEqual({ handles: [], body: undefined });
});

it("draws a spilled-over range's start on its first page and its end on the next", () => {
  const spilled = record("PUPR5FG5", "highlight", {
    pageIndex: 0,
    rects: [RECT],
    nextPageRects: [[72, 740, 150, 752]],
  });
  const grouped = groupAnnotationsByPage([spilled]);
  const drawnOn = (pageIndex: number) => {
    const page = pageView();
    renderAnnotationOverlay(page, {
      font: MONO,
      annotations: grouped.get(pageIndex) ?? [],
      selected: new Set(["PUPR5FG5"]),
      handles: true,
    });
    return Object.keys(handlesIn(page));
  };

  expect(drawnOn(0)).toEqual(["start"]);
  expect(drawnOn(1)).toEqual(["end"]);
});

function highlight(): AnnotationRecord {
  return record("PUPR5FG5", "highlight", {
    pageIndex: 0,
    rects: [RECT],
  });
}

function record(
  key: string,
  type: AnnotationRecord["type"],
  position: unknown,
): AnnotationRecord {
  return {
    ...annotation(key, type, position),
    color: FIXTURE_COLORS[key] ?? null,
    comment: type === "text" ? "Making figures is hard :(" : null,
  };
}

function pageAnnotations(records: readonly AnnotationRecord[]) {
  return groupAnnotationsByPage(records).get(0) ?? [];
}

function pageView(
  built: OverlayPageView["viewport"] = viewport(),
): OverlayPageView {
  return { div: document.createElement("div"), viewport: built };
}

function overlayIn(page: OverlayPageView): SVGElement {
  return page.div.querySelector<SVGElement>(
    `.${themeHook.pdfAnnotationOverlay}`,
  )!;
}

function markIn(page: OverlayPageView, key: string): SVGElement {
  return page.div.querySelector<SVGElement>(
    `[data-zotero-annotation-key="${key}"]`,
  )!;
}

function rectOf(page: OverlayPageView, key: string): (string | null)[] {
  const mark = markIn(page, key);
  return ["x", "y", "width", "height"].map((name) => mark.getAttribute(name));
}

function round(value: string | null): number {
  return Math.round(Number(value) * 1000) / 1000;
}
