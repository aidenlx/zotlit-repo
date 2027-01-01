import type { PdfEngine } from "#/core/index.ts";

import { testHost } from "#test/host.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  addStyle,
  installStyles,
  mountFixture,
  scrollHandled,
  testEngine,
  within,
} from "#test/reader.ts";

export interface Zoom {
  readonly movedPoints: number;
  readonly scales: number;
}

const NOTCH = 120;
const PINCH = 3;
const ZOOMS = {
  "out, near the right side": {
    width: 1200,
    zoom: 3,
    scrolledShare: [0.9, 0.4],
    cursorShare: [0.9, 0.5],
    wheel: [NOTCH],
  },
  "in and out, near the right side": {
    width: 968,
    zoom: 1.5,
    scrolledShare: [0.5, 0.4],
    cursorShare: [0.94, 0.7],
    wheel: [-NOTCH, -NOTCH, NOTCH, NOTCH],
  },
  "in and out, at the end of the PDF": {
    width: 968,
    zoom: 1.5,
    scrolledShare: [0.5, 1],
    cursorShare: [0.5, 0.6],
    wheel: [-NOTCH, -NOTCH, NOTCH, NOTCH],
  },
  "in and out, below the last page": {
    width: 968,
    zoom: 1.5,
    scrolledShare: [0.5, 0.995],
    cursorShare: [0.5, 0.98],
    coveredPx: 120,
    wheel: [-NOTCH, NOTCH],
  },
  "in and out, with a pinch on a trackpad": {
    width: 968,
    zoom: 1.5,
    scrolledShare: [0.5, 0.4],
    cursorShare: [0.7, 0.7],
    wheel: [
      ...Array.from({ length: 40 }, () => -PINCH),
      ...Array.from({ length: 40 }, () => PINCH),
    ],
  },
} as const;
const PIXELS_PER_POINT = 4 / 3;

type Point = readonly [x: number, y: number];

interface ZoomPane extends Disposable {
  readonly container: HTMLElement;
  at(share: Point): Point;
  trackPdfPoint(at: Point): {
    measureBeforeDraw(at: Point): void;
    result(): Zoom;
  };
}

async function zoomPane(
  engine: PdfEngine,
  options: {
    readonly width: number;
    readonly zoom: number;
    readonly scrolledShare: Point;
    readonly coveredPx?: number;
  },
): Promise<ZoomPane> {
  const edge = { covered: options.coveredPx ?? 0, keyboard: 0 };
  const mounted = mountFixture(engine, {
    source: bytesSource("equal.pdf", pagesPdf(4)),
    host: {
      ...testHost(),
      lowerEdge: { get: () => edge, subscribe: () => () => {} },
    },
  });
  const { reader, element } = mounted;
  const { container } = reader;
  addStyle(
    element,
    `position: fixed; bottom: 0; width: ${options.width}px; height: 800px;`,
  );
  await within("ready", reader.whenReady());
  reader.set({ zoom: options.zoom });
  await within("settled", reader.settled());
  const { scrollWidth, scrollHeight, clientWidth, clientHeight } = container;
  container.scrollTo({
    left: (scrollWidth - clientWidth) * options.scrolledShare[0],
    top: (scrollHeight - clientHeight) * options.scrolledShare[1],
    behavior: "instant",
  });
  await scrollHandled(container);
  await within("settled after the scroll", reader.settled());
  const page = reader.pageAt(reader.state.get().pageIndex)!;
  const onPage = ([x, y]: Point): Point => {
    const { left, top } = page.div.getBoundingClientRect();
    return [x - left - page.div.clientLeft, y - top - page.div.clientTop];
  };
  return {
    container,
    at: ([x, y]) => {
      const { left, top } = container.getBoundingClientRect();
      return [left + clientWidth * x, top + clientHeight * y];
    },
    trackPdfPoint: (from) => {
      const start = onPage(from);
      const nearest: Point = [
        Math.min(Math.max(start[0], 0), page.viewport.width),
        Math.min(Math.max(start[1], 0), page.viewport.height),
      ];
      const gap = [start[0] - nearest[0], start[1] - nearest[1]] as const;
      const [left = 0, top = 0] = page.viewport.convertToPdfPoint(
        ...nearest,
      ) as number[];
      const scales = new Set([reader.state.get().scale]);
      let movedPoints = 0;
      return {
        measureBeforeDraw: (to) => {
          const { scale } = reader.state.get();
          scales.add(scale);
          const [x, y] = onPage(to);
          const [pointX = 0, pointY = 0] = page.viewport.convertToViewportPoint(
            left,
            top,
          ) as number[];
          movedPoints = Math.max(
            movedPoints,
            Math.hypot(pointX + gap[0] - x, pointY + gap[1] - y) /
              (scale * PIXELS_PER_POINT),
          );
        },
        result: () => ({ movedPoints, scales: scales.size }),
      };
    },
    [Symbol.dispose]: () => mounted[Symbol.dispose](),
  };
}

async function wheeled(
  engine: PdfEngine,
  { cursorShare, wheel, ...options }: (typeof ZOOMS)[keyof typeof ZOOMS],
): Promise<Zoom> {
  using pane = await zoomPane(engine, options);
  const at = pane.at(cursorShare);
  const [clientX, clientY] = at;
  const point = pane.trackPdfPoint(at);
  for (const deltaY of wheel) {
    pane.container.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY,
        ctrlKey: true,
        clientX,
        clientY,
        bubbles: true,
        cancelable: true,
      }),
    );
    point.measureBeforeDraw(at);
  }
  return point.result();
}

async function pinched(engine: PdfEngine): Promise<Zoom> {
  using pane = await zoomPane(engine, {
    width: 968,
    zoom: 1.5,
    scrolledShare: [0.5, 0.4],
  });
  const { container } = pane;
  const [startX, startY] = pane.at([0.5, 0.5]);
  const middle = (step: number): Point => [
    startX + step * 6,
    startY - step * 9,
  ];
  const touch = (type: string, step: number) => {
    const [x, y] = middle(step);
    const touches = [-1, 1].map((side, identifier) => {
      const clientX = x + side * (60 + step * 15);
      return new Touch({
        identifier,
        target: container,
        clientX,
        clientY: y,
        screenX: clientX,
        screenY: y,
      });
    });
    container.dispatchEvent(
      new TouchEvent(type, {
        touches,
        changedTouches: touches,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  touch("touchstart", 0);
  const point = pane.trackPdfPoint(middle(0));
  for (let step = 1; step <= 12; step++) {
    touch("touchmove", step);
    point.measureBeforeDraw(middle(step));
  }
  return point.result();
}

export async function run(): Promise<Readonly<Record<string, Zoom>>> {
  installStyles();
  using engine = testEngine();
  const zooms: Record<string, Zoom> = {
    "in, with two fingers that move": await pinched(engine),
  };
  for (const [name, zoom] of Object.entries(ZOOMS)) {
    zooms[name] = await wheeled(engine, zoom);
  }
  return zooms;
}
