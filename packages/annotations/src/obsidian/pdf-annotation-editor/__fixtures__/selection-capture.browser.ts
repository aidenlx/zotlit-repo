import type { OverlayPageView } from "#obsidian/pdf-annotation-editor/render.ts";
import type {
  ClientBox,
  SelectionPage,
} from "#obsidian/pdf-annotation-editor/selection-capture.ts";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  pdfRectsOf,
  selectionPagesOf,
} from "#obsidian/pdf-annotation-editor/selection-capture.ts";

interface SelectedPage {
  readonly pageIndex: number;
  readonly start: number | null;
  readonly end: number | null;
}

export interface SelectionCaptureReport {
  readonly onePage: readonly (SelectedPage & { readonly chosen: string })[];
  readonly twoPages: readonly SelectedPage[];
  readonly boxes: readonly ClientBox[];
  readonly textBox: ClientBox;
  readonly rects: SelectionPage["rects"];
  readonly rectsOfBoxes: SelectionPage["rects"];
  readonly wholePageBoxes: readonly ClientBox[];
  readonly spanTextBoxes: readonly ClientBox[];
  readonly pageBox: ClientBox;
  readonly insideBorder: ClientBox;
  readonly withNoTextLayer: readonly unknown[];
}

const SCALE = 1.5;
const WIDTH = 300;
const HEIGHT = 200;
const BORDER = 6;

const viewport = stubService<OverlayPageView["viewport"]>("PDFPageViewport", {
  transform: [SCALE, 0, 0, -SCALE, 0, HEIGHT],
});

function addPage(spans: readonly string[] | null) {
  const div = document.createElement("div");
  div.className = "page";
  div.style.cssText = `position: relative; width: ${WIDTH}px; height: ${HEIGHT}px; border: ${BORDER}px solid`;
  document.body.append(div);
  const layer = document.createElement("div");
  if (spans) {
    layer.className = "textLayer";
    div.append(layer);
    for (const text of spans)
      layer.append(
        Object.assign(document.createElement("span"), { textContent: text }),
      );
    layer.append(
      Object.assign(document.createElement("div"), {
        className: "endOfContent",
        style: "position: absolute; inset: 0",
      }),
    );
  } else div.textContent = "no layer";
  return { div, layer, view: { div, viewport } };
}

const textOf = (layer: Element, index: number) =>
  layer.children[index]!.firstChild!;

function rangeOf(from: [Node, number], to: [Node, number]): Range {
  const range = document.createRange();
  range.setStart(...from);
  range.setEnd(...to);
  return range;
}

const boxOf = ({ left, top, right, bottom }: DOMRect): ClientBox => ({
  left,
  top,
  right,
  bottom,
});

export function run(): SelectionCaptureReport {
  const first = addPage(["Scientific ", "visualization", "."]);
  const second = addPage(["on the next page."]);
  const bare = addPage(null);
  const pages = [
    { pageIndex: 1, view: second.view },
    { pageIndex: 0, view: first.view },
  ];
  const across = rangeOf(
    [textOf(first.layer, 0), 2],
    [textOf(second.layer, 0), 11],
  );
  const word = rangeOf(
    [textOf(first.layer, 1), 2],
    [textOf(first.layer, 1), 9],
  );
  const [read] = selectionPagesOf(word, pages);
  const whole = document.createRange();
  whole.selectNodeContents(first.layer);
  const [readWhole] = selectionPagesOf(whole, pages);
  const outer = first.div.getBoundingClientRect();
  const all = document.createRange();
  all.selectNodeContents(bare.div);
  return {
    onePage: selectionPagesOf(
      rangeOf([textOf(first.layer, 0), 4], [textOf(first.layer, 1), 6]),
      pages,
    ).map(({ pageIndex, start, end, layerText }) => ({
      pageIndex,
      start,
      end,
      chosen: layerText.slice(start!, end!),
    })),
    twoPages: selectionPagesOf(across, pages).map(
      ({ pageIndex, start, end }) => ({ pageIndex, start, end }),
    ),
    boxes: read!.clientRects,
    textBox: boxOf(word.getBoundingClientRect()),
    rects: readWhole!.rects,
    rectsOfBoxes: pdfRectsOf(
      readWhole!.box,
      viewport.transform,
      readWhole!.clientRects,
    ),
    wholePageBoxes: readWhole!.clientRects,
    spanTextBoxes: [...first.layer.querySelectorAll("span")].map((span) => {
      const text = document.createRange();
      text.selectNodeContents(span);
      return boxOf(text.getBoundingClientRect());
    }),
    pageBox: boxOf(read!.box as DOMRect),
    insideBorder: {
      left: outer.left + BORDER,
      top: outer.top + BORDER,
      right: outer.right - BORDER,
      bottom: outer.bottom - BORDER,
    },
    withNoTextLayer: selectionPagesOf(all, [{ pageIndex: 0, view: bare.view }]),
  };
}
