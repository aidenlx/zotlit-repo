import type { PdfReader } from "#/core/index.ts";
import type { TestWindow } from "#test/reader.ts";

import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  addObsidianFocusRule,
  addStyle,
  installStyles,
  mountFixture,
  observeFor,
  part,
  placeOf,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

interface Stop {
  readonly at: string;
  readonly pageIndex: number;
  readonly moved: number;
}

interface Focus {
  readonly at: string;
  readonly pageIndex: number;
}

export interface TabStopsReport {
  readonly pageDown: {
    readonly start: Focus;
    readonly end: Focus;
    readonly tab: Stop;
  };
  readonly zoomedOnLink: readonly string[];
  readonly clickedText: {
    readonly zoomed: Focus;
    readonly pageLeft: Focus;
    readonly tab: Stop;
  };
  readonly textLayersAtPage20: readonly number[];
  readonly forward: readonly Stop[];
  readonly back: readonly Stop[];
  readonly ring: {
    readonly opened: string;
    readonly tabbed: string;
    readonly pxAboveBar: number;
  };
  readonly secondPage: readonly Stop[];
  readonly linkAtBar: {
    readonly above: Stop;
    readonly cut: Stop;
    readonly covered: Stop;
  };
}

const PAGES = 30;
const READ = 19;

function link(name: string, top: number): string {
  return `<< /Type /Annot /Subtype /Link /Rect [72 ${top - 20} 200 ${top}] /Border [0 0 0] /A << /S /URI /URI (https://example.com/${name}) >> >>`;
}

function stopOf(reader: PdfReader): string {
  const focused = reader.root.ownerDocument.activeElement as HTMLElement;
  const page = focused.closest<HTMLElement>(".page")?.dataset.pageNumber;
  if (!page)
    return (
      focused.dataset.zprPart ??
      (focused.matches(".pdfViewer") ? "pages" : focused.tagName)
    );
  const name = focused.getAttribute("href") ?? focused.className;
  return `page ${page}: ${name.split(" ")[0]}`;
}

function ringOf(reader: PdfReader): string {
  const { outlineStyle, outlineWidth } = getComputedStyle(
    part(reader, "page-ring"),
  );
  return outlineStyle === "none" ? "none" : `${outlineWidth} ${outlineStyle}`;
}

export async function run({
  pressKey,
  click,
}: TestWindow): Promise<TabStopsReport> {
  installStyles();
  addObsidianFocusRule();
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource(
      "links.pdf",
      pagesPdf(PAGES, {
        0: link("first", 700),
        1: `${link("second", 700)} ${link("second-below", 60)}`,
        [READ]: `${link("in-view", 700)} ${link("below", 60)}`,
        [READ + 1]: link("next", 700),
      }),
    ),
  });
  const { reader, element } = mounted;
  await within("ready", reader.whenReady());

  const links = (pageIndex: number) =>
    reader.pageAt(pageIndex)!.div.querySelectorAll("a[href]").length;
  const drawn = async (pageIndex: number, count: number) => {
    await within("drawn", reader.whenRendered(pageIndex));
    await within("settled", reader.settled());
    await until("the links of the page", () => links(pageIndex) === count);
    await observeFor(200, "pdf.js updates again 100 ms after a scroll");
  };
  const read = async (pageIndex: number, count: number) => {
    await reader.navigate({ pageIndex });
    await drawn(pageIndex, count);
    reader.focus();
  };
  const press = async (times: number, back = false): Promise<Stop[]> => {
    const start = placeOf(reader);
    const stops: Stop[] = [];
    for (let count = 0; count < times; count++) {
      await pressKey("Tab", { shift: back });
      await observeFor(200, "a Tab that leaves the place scrolls the pages");
      const { pageIndex, top } = placeOf(reader);
      stops.push({
        at: stopOf(reader),
        pageIndex,
        moved: Math.round(start.top - top),
      });
    }
    return stops;
  };

  const scroller = part(reader, "scroller");
  const scrollEnd = (): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    scroller.addEventListener(
      "scrollend",
      () => requestAnimationFrame(() => resolve()),
      { once: true },
    );
    return promise;
  };
  const focus = (): Focus => ({
    at: stopOf(reader),
    pageIndex: placeOf(reader).pageIndex,
  });
  const zoomTo = async (zoom: number) => {
    reader.set({ zoom });
    await observeFor(600, "pdf.js draws the page again after a zoom");
  };

  await read(0, 1);
  await press(1);
  const start = focus();
  while (placeOf(reader).pageIndex < READ) {
    const ended = scrollEnd();
    await pressKey("PageDown");
    await within("the scroll of a Page Down", ended);
  }
  const end = focus();
  // Chromium scrolls a Page Down by 7/8 of the view, but on macOS by the view less 40 px, so the walk ends at a different place.
  await reader.navigate({ pageIndex: READ });
  await drawn(READ, 2);
  const pageDown = { start, end, tab: (await press(1))[0]! };

  await read(0, 1);
  await press(1);
  const zoomedOnLink: string[] = [];
  for (const zoom of [1.5, 0.8, 1]) {
    await zoomTo(zoom);
    zoomedOnLink.push(stopOf(reader));
  }

  const text = reader
    .pageAt(0)!
    .div.querySelector(".textLayer span")!
    .getBoundingClientRect();
  await click(text.left + 5, text.top + 5);
  await zoomTo(1.2);
  await zoomTo(1);
  const zoomed = focus();
  for (let pageIndex = 1; pageIndex <= READ; pageIndex++) {
    await reader.navigate({ pageIndex });
    await within("drawn", reader.whenRendered(pageIndex));
  }
  await until("the links of page 20", () => links(READ) === 2);
  await observeFor(200, "pdf.js updates again 100 ms after a scroll");
  const clickedText = {
    zoomed,
    pageLeft: focus(),
    tab: (await press(1))[0]!,
  };

  await read(0, 1);
  await read(READ, 2);
  const opened = ringOf(reader);
  const textLayersAtPage20 = Array.from(
    reader.root.querySelectorAll<HTMLElement>(".page:has(.textLayer)"),
    ({ dataset }) => Number(dataset.pageNumber),
  );
  const forward = await press(2);
  const back = await press(2, true);
  const tabbed = ringOf(reader);
  await read(1, 2);
  const secondPage = await press(2);

  addStyle(element, "width: 330px;");
  await until(
    "the lower bar",
    () => reader.root.querySelector('[data-zpr-part="bar"]') !== null,
  );
  const barTop = part(reader, "bar").getBoundingClientRect().top;
  const pxAboveBar =
    barTop - part(reader, "page-ring").getBoundingClientRect().bottom;
  await read(1, 2);
  const below = reader.pageAt(1)!.div.querySelectorAll("a[href]")[1]!;
  const tabWithLinkAt = async (pxFromBar: number): Promise<Stop> => {
    scroller.scrollTop +=
      below.getBoundingClientRect().bottom - barTop - pxFromBar;
    await observeFor(200, "pdf.js updates again 100 ms after a scroll");
    reader.focus();
    return (await press(1))[0]!;
  };
  const { height } = below.getBoundingClientRect();
  const linkAtBar = {
    above: await tabWithLinkAt(-5),
    cut: await tabWithLinkAt(height / 2),
    covered: await tabWithLinkAt(height + 5),
  };
  return {
    pageDown,
    zoomedOnLink,
    clickedText,
    textLayersAtPage20,
    forward,
    back,
    ring: { opened, tabbed, pxAboveBar },
    secondPage,
    linkAtBar,
  };
}
