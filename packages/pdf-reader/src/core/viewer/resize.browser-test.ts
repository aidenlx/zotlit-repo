import type { PdfEngine, PdfReader, ReaderZoom } from "#/core/index.ts";

import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  addStyle,
  answered,
  frame,
  installStyles,
  mountFixture,
  observeFor,
  testEngine,
  topEdge,
  within,
} from "#test/reader.ts";

export interface ResizeReport {
  readonly grown: Readonly<
    Record<
      "width" | "fixed",
      { readonly settled: string; readonly painted: number }
    >
  >;
  readonly returned: Readonly<
    Record<
      "width" | "fixed" | "atOnce",
      {
        readonly pageIndex: number;
        readonly movedPoints: number;
      }
    >
  >;
  readonly fitted: Readonly<
    Record<
      "width" | "embed" | "height",
      {
        readonly settled: string;
        readonly changes: number;
        readonly sideways: number;
      }
    >
  >;
}

/** The first delivery of a new observer comes after the older observers of the reader ran for the same layout, at any frame rate. */
function layoutObserved(element: Element): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const observer = new ResizeObserver(() => {
    observer.disconnect();
    resolve();
  });
  observer.observe(element);
  return promise;
}

/** Gives the reader 5 px less than its content needs. A fit with room for the 12 px scrollbar then needs no scrollbar. */
async function fitAtScrollbarEdge(
  engine: PdfEngine,
  fit: {
    readonly zoom: "page-width" | "page-height";
    readonly kind?: "embed";
    readonly pages: number;
    readonly side: "width" | "height";
    readonly content: string;
  },
): Promise<ResizeReport["fitted"]["width"]> {
  const { zoom, kind = "view", pages, side, content } = fit;
  using mounted = mountFixture(engine, {
    source: bytesSource(`${zoom}.pdf`, pagesPdf(pages)),
    kind,
  });
  const { reader, element } = mounted;
  const { container } = reader;
  await within(`${zoom} ready`, reader.whenReady());
  reader.set({ zoom });
  const resize = async (size: number) => {
    element.style[side] = `${size}px`;
    await within(`${zoom} resize`, layoutObserved(container));
  };
  await resize(6000);
  const clear = container.querySelector(content)!.getBoundingClientRect()[side];
  // A page that is wider only by the room of the vertical scrollbar needs no horizontal scrollbar, so the room counts as a part of the container.
  const chrome =
    6000 - (side === "width" ? container.offsetWidth : container.offsetHeight);
  // The last fit before the edge has a scrollbar, so the fit at the edge has none.
  await resize(160);
  await resize(clear - 5 + chrome);

  let changes = 0;
  let last = reader.state.get().scale;
  const off = reader.state.subscribe(({ scale }) => {
    if (scale === last) return;
    last = scale;
    changes++;
  });
  const settled = await answered(reader.settled(), () => "settled");
  for (let round = 0; round < 2; round++)
    await within(`${zoom} next layout`, layoutObserved(container));
  off();
  return {
    settled,
    changes,
    sideways: container.scrollWidth - container.clientWidth,
  };
}

async function grown(engine: PdfEngine): Promise<ResizeReport["grown"]> {
  const grow = async (zoom: ReaderZoom) => {
    using mounted = mountFixture(engine, {
      source: bytesSource("grown.pdf", pagesPdf(4)),
    });
    const { reader, element } = mounted;
    addStyle(element, "height: 200px;");
    await within("grown ready", reader.whenReady());
    reader.set({ zoom });
    await within("grown settled", reader.settled());
    // pdf.js draws one page ahead of the visible one, then it stops.
    await within("page ahead", reader.whenRendered(1));
    // At the top, a taller reader moves no scroll position, so pdf.js gets no scroll event.
    reader.container.scrollTop = 0;
    await observeFor(200, "pdf.js updates again 100 ms after a scroll");
    addStyle(element, "height: 4200px;");
    await within("grown resize", layoutObserved(reader.container));
    const settled = await answered(reader.settled(), () => "settled");
    return { settled, painted: reader.renderedPages().length };
  };
  return { width: await grow("page-width"), fixed: await grow(0.5) };
}

async function returned(engine: PdfEngine): Promise<ResizeReport["returned"]> {
  const takeOutAndPutBack = async (
    zoom: ReaderZoom,
    putBack: (element: HTMLElement, reader: PdfReader) => Promise<void>,
  ) => {
    using mounted = mountFixture(engine, {
      source: bytesSource("returned.pdf", pagesPdf(4)),
      kind: "embed",
    });
    const { reader, element } = mounted;
    await within("returned ready", reader.whenReady());
    reader.set({ zoom });
    await reader.navigate({ pageIndex: 2, top: 500 });
    await within("returned settled", reader.settled());
    const before = topEdge(reader, 2);
    element.remove();
    await putBack(element, reader);
    await within("returned settled again", reader.settled());
    return {
      pageIndex: reader.state.get().pageIndex,
      movedPoints: Math.abs(topEdge(reader, 2) - before),
    };
  };
  const later = async (element: HTMLElement, reader: PdfReader) => {
    await frame();
    await frame();
    addStyle(element, "width: 620px;");
    document.body.append(element);
    await within("returned layout", layoutObserved(reader.container));
  };
  const atOnce = async (element: HTMLElement, reader: PdfReader) => {
    document.body.append(element);
    reader.reattached();
  };
  return {
    width: await takeOutAndPutBack("page-width", later),
    fixed: await takeOutAndPutBack(0.5, later),
    atOnce: await takeOutAndPutBack("page-width", atOnce),
  };
}

async function fitted(engine: PdfEngine): Promise<ResizeReport["fitted"]> {
  const style = document.createElement("style");
  style.textContent =
    "[data-zpr-part='scroller']::-webkit-scrollbar { width: 12px; height: 12px; }";
  document.head.append(style);
  try {
    return {
      width: await fitAtScrollbarEdge(engine, {
        zoom: "page-width",
        pages: 6,
        side: "height",
        content: ".pdfViewer",
      }),
      embed: await fitAtScrollbarEdge(engine, {
        zoom: "page-width",
        kind: "embed",
        pages: 6,
        side: "height",
        content: ".pdfViewer",
      }),
      height: await fitAtScrollbarEdge(engine, {
        zoom: "page-height",
        pages: 1,
        side: "width",
        content: ".page",
      }),
    };
  } finally {
    style.remove();
  }
}

export async function run(): Promise<ResizeReport> {
  installStyles();
  using engine = testEngine();
  return {
    grown: await grown(engine),
    returned: await returned(engine),
    fitted: await fitted(engine),
  };
}
