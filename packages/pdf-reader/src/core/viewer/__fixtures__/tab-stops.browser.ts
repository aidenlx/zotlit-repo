import type { PdfReader } from "#/core/index.ts";
import type { PressTab } from "#test/reader.ts";

import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  installStyles,
  mountFixture,
  observeFor,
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
  /** The pages whose layers are still in the document while page 20 is read. */
  readonly drawn: readonly number[];
  readonly forward: readonly Stop[];
  readonly back: readonly Stop[];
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

export async function run(pressTab: PressTab): Promise<TabStopsReport> {
  installStyles();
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
  const { reader } = mounted;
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
  const drawn = Array.from(
    reader.root.querySelectorAll<HTMLElement>(".page:has(.textLayer)"),
    ({ dataset }) => Number(dataset.pageNumber),
  );
  const forward = await press(2);
  const back = await press(2, true);
  await read(1, 1);
  const secondPage = await press(2);
  return { drawn, forward, back, secondPage };
}
