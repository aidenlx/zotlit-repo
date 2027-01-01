import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  installStyles,
  mountFixture,
  scrollHandled,
  testEngine,
  within,
} from "#test/reader.ts";

/** pdf.js does not draw a page again between two zooms that are both over its canvas limit, so each large zoom starts from 1. */
const ZOOMS = [5, 1, 5.5, 1, 6.5, 1];
const PAGE_1_IN_VIEW_PX = 50;

export async function run(): Promise<Readonly<Record<string, number>>> {
  installStyles();
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource("pages.pdf", pagesPdf(3)),
  });
  const { reader } = mounted;
  const { container } = reader;
  await within("ready", reader.whenReady());
  reader.set({ zoom: 1 });
  await within("settled", reader.settled());
  const { div } = reader.pageAt(1)!;
  container.scrollTo({
    top: div.offsetTop - PAGE_1_IN_VIEW_PX,
    behavior: "instant",
  });
  await scrollHandled(container);
  const movedPixels: Record<string, number> = {};
  for (const [index, zoom] of ZOOMS.entries()) {
    reader.set({ zoom });
    const before = div.getBoundingClientRect().top;
    await within("drawn", reader.settled());
    movedPixels[`${ZOOMS[index - 1] ?? 1} to ${zoom}`] =
      div.getBoundingClientRect().top - before;
  }
  return movedPixels;
}
