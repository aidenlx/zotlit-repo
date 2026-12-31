import type { PdfEngine, PdfReader, ReaderZoom } from "#/core/index.ts";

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
const PORTRAIT = [375, 615] as const;
const LANDSCAPE = [667, 323] as const;

async function rotateTo(
  reader: PdfReader,
  element: HTMLElement,
  [width, height]: readonly [number, number],
): Promise<void> {
  addStyle(element, `width: ${width}px; height: ${height}px;`);
  // WebKit on iOS sends this event when it clamps the offset. Chromium clamps it and sends none.
  reader.container.dispatchEvent(new Event("scroll"));
  await frame();
  await frame();
  await within("settled after the rotation", reader.settled());
  await observeFor(200, "pdf.js updates again 100 ms after a scroll");
}

async function pixelsMovedByRotation(
  engine: PdfEngine,
  {
    zoom,
    scrolledBy = 0,
    pageIndex = 1,
  }: {
    readonly zoom: ReaderZoom;
    readonly scrolledBy?: number;
    readonly pageIndex?: number;
  },
): Promise<number> {
  using mounted = mountFixture(engine, {
    source: bytesSource("short.pdf", pagesPdf(3)),
  });
  const { reader, element } = mounted;
  const { container } = reader;
  addStyle(element, `width: ${PORTRAIT[0]}px; height: ${PORTRAIT[1]}px;`);
  await within("ready", reader.whenReady());
  reader.set({ zoom });
  await within("settled", reader.settled());
  container.scrollTo({
    top: container.scrollHeight - container.clientHeight - 100,
    behavior: "instant",
  });
  await scrollHandled(container);
  await within("settled at the end", reader.settled());
  await rotateTo(reader, element, LANDSCAPE);
  container.scrollTop += scrolledBy;
  const before = topEdge(reader, pageIndex);
  await rotateTo(reader, element, PORTRAIT);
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
    "page-fit, while the person scrolls": await pixelsMovedByRotation(engine, {
      zoom: "page-fit",
      scrolledBy: -320,
      pageIndex: 0,
    }),
  };
}
