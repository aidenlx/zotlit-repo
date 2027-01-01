import type { PdfReader } from "#/core/index.ts";
import type { PressTab } from "#test/reader.ts";

import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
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

export interface TabStopsReport {
  readonly textLayersAtPage20: readonly number[];
  readonly forward: readonly Stop[];
  readonly back: readonly Stop[];
  readonly ring: {
    readonly opened: string;
    readonly tabbed: string;
    readonly pxAboveBar: number;
  };
  readonly secondPage: readonly Stop[];
}

const PAGES = 30;
const READ = 19;

function link(name: string, top: number): string {
  return `<< /Type /Annot /Subtype /Link /Rect [72 ${top - 20} 200 ${top}] /Border [0 0 0] /A << /S /URI /URI (https://example.com/${name}) >> >>`;
}

function stopOf(reader: PdfReader): string {
  const focused = reader.root.ownerDocument.activeElement as HTMLElement;
  const page = focused.closest<HTMLElement>(".page")?.dataset.pageNumber;
  if (!page) return focused.dataset.zprPart ?? focused.tagName;
  const name = focused.getAttribute("href") ?? focused.className;
  return `page ${page}: ${name}`;
}

function ringOf(reader: PdfReader): string {
  const { outlineStyle, outlineWidth } = getComputedStyle(
    part(reader, "page-ring"),
  );
  return outlineStyle === "none" ? "none" : `${outlineWidth} ${outlineStyle}`;
}

/** Obsidian takes the outline of each focused element, and its styles have no layer. */
function addObsidianFocusRule(): void {
  const style = document.createElement("style");
  style.textContent = ":focus { outline: none; }";
  document.head.append(style);
}

export async function run(pressTab: PressTab): Promise<TabStopsReport> {
  installStyles();
  addObsidianFocusRule();
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource(
      "links.pdf",
      pagesPdf(PAGES, {
        0: link("first", 740),
        1: link("second", 740),
        [READ]: `${link("in-view", 740)} ${link("below", 60)}`,
        [READ + 1]: link("next", 740),
      }),
    ),
  });
  const { reader, element } = mounted;
  await within("ready", reader.whenReady());

  const links = (pageIndex: number) =>
    reader.pageAt(pageIndex)!.div.querySelectorAll("a[href]").length;
  const read = async (pageIndex: number, count: number) => {
    await reader.navigate({ pageIndex });
    await within("drawn", reader.whenRendered(pageIndex));
    await within("settled", reader.settled());
    await until("the links of the page", () => links(pageIndex) === count);
    await observeFor(200, "pdf.js updates again 100 ms after a scroll");
    reader.focus();
  };
  const press = async (times: number, back = false): Promise<Stop[]> => {
    const start = placeOf(reader);
    const stops: Stop[] = [];
    for (let count = 0; count < times; count++) {
      await pressTab({ back });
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

  await until("the links of page 1", () => links(0) === 1);
  await read(READ, 2);
  const textLayersAtPage20 = Array.from(
    reader.root.querySelectorAll<HTMLElement>(".page:has(.textLayer)"),
    ({ dataset }) => Number(dataset.pageNumber),
  );
  const opened = ringOf(reader);
  const forward = await press(2);
  const back = await press(2, true);
  const tabbed = ringOf(reader);
  await read(1, 1);
  const secondPage = await press(2);
  addStyle(element, "width: 330px;");
  await until(
    "the lower bar",
    () => reader.root.querySelector('[data-zpr-part="bar"]') !== null,
  );
  const pxAboveBar =
    part(reader, "bar").getBoundingClientRect().top -
    part(reader, "page-ring").getBoundingClientRect().bottom;
  const ring = { opened, tabbed, pxAboveBar };
  return { textLayersAtPage20, forward, back, ring, secondPage };
}
