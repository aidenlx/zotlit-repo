import type {
  LowerEdge,
  PdfEngine,
  PdfReader,
  ReaderZoom,
} from "#/core/index.ts";

import { cell } from "#test/contributions.ts";
import { testHost } from "#test/host.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  addStyle,
  frame,
  installStyles,
  mountFixture,
  observeFor,
  scrollHandled,
  testEngine,
  topEdge,
  within,
} from "#test/reader.ts";

const PIXELS_PER_POINT = 4 / 3;
const PORTRAIT = { width: 375, height: 615, covered: 57 };
const LANDSCAPE = { width: 667, height: 323, covered: 49 };

interface Phone {
  readonly reader: PdfReader;
  readonly element: HTMLElement;
  readonly cover: (px: number) => void;
}

async function rotateTo(
  { reader, element, cover }: Phone,
  { width, height, covered }: typeof PORTRAIT,
): Promise<void> {
  addStyle(element, `width: ${width}px; height: ${height}px;`);
  // iOS sends the scroll event of a clamp before the resize observer runs, Chromium after.
  reader.container.dispatchEvent(new Event("scroll"));
  await frame();
  await frame();
  // Obsidian on an iPhone gives the height of its bar after the pane has its new size.
  cover(covered);
  await within("settled after the rotation", reader.settled());
  await observeFor(200, "pdf.js updates again 100 ms after a scroll");
}

async function pixelsMovedByRotation(
  engine: PdfEngine,
  {
    zoom,
    fromEnd = 100,
    scrolledBy = 0,
    pageIndex = 1,
  }: {
    readonly zoom: ReaderZoom;
    readonly fromEnd?: number;
    readonly scrolledBy?: number;
    readonly pageIndex?: number;
  },
): Promise<number> {
  const edge = cell<LowerEdge>({ covered: PORTRAIT.covered, keyboard: 0 });
  using mounted = mountFixture(engine, {
    source: bytesSource("short.pdf", pagesPdf(3)),
    host: { ...testHost(), lowerEdge: edge },
  });
  const { reader, element } = mounted;
  const { container } = reader;
  const phone: Phone = {
    reader,
    element,
    cover: (covered) => edge.set({ covered, keyboard: 0 }),
  };
  element.style.cssText = `position: fixed; bottom: 0; width: ${PORTRAIT.width}px; height: ${PORTRAIT.height}px;`;
  await within("ready", reader.whenReady());
  reader.set({ zoom });
  await within("settled", reader.settled());
  container.scrollTo({
    top: container.scrollHeight - container.clientHeight - fromEnd,
    behavior: "instant",
  });
  await scrollHandled(container);
  await within("settled at the end", reader.settled());
  await rotateTo(phone, LANDSCAPE);
  container.scrollTop += scrolledBy;
  const before = topEdge(reader, pageIndex);
  await rotateTo(phone, PORTRAIT);
  const { scale } = reader.state.get();
  return (
    Math.abs(topEdge(reader, pageIndex) - before) * scale * PIXELS_PER_POINT
  );
}

export async function run(): Promise<Readonly<Record<string, number>>> {
  installStyles();
  using engine = testEngine();
  return {
    "page-fit": await pixelsMovedByRotation(engine, { zoom: "page-fit" }),
    "page-height": await pixelsMovedByRotation(engine, { zoom: "page-height" }),
    "page-fit, at the end": await pixelsMovedByRotation(engine, {
      zoom: "page-fit",
      fromEnd: 0,
    }),
    "page-fit, while the person scrolls": await pixelsMovedByRotation(engine, {
      zoom: "page-fit",
      scrolledBy: -320,
      pageIndex: 0,
    }),
  };
}
