import type { PdfEngine, PdfReader } from "#/core/index.ts";

import { buildPdf, bytesSource } from "#test/pdf.ts";
import {
  addStyle,
  frame,
  installStyles,
  mountFixture,
  nextEvent,
  observeFor,
  testEngine,
  topEdge,
  within,
} from "#test/reader.ts";

interface Landing {
  readonly pageIndex: number;
  readonly movedPoints: number;
  readonly fittedWidth: number;
}

export interface PlaceReport {
  readonly jump: Landing;
  readonly narrowed: Landing;
  readonly widened: Landing;
  readonly openedOutside: Readonly<Record<"atOnce" | "later", Landing>>;
}

/** Page 2 is wider than the pages beside it. */
const SHEETS = [
  [612, 1000],
  [792, 612],
  [420, 595],
  [612, 792],
] as const;
const PIXELS_PER_POINT = 4 / 3;
const FIT_MARGIN = 40;

function mixedSource() {
  return bytesSource(
    "mixed.pdf",
    buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${SHEETS.map((_, index) => `${3 + index} 0 R`).join(" ")}] /Count ${SHEETS.length} >>`,
      ...SHEETS.map(
        ([width, height]) =>
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] >>`,
      ),
    ]),
  );
}

async function landingOf(reader: PdfReader): Promise<Landing> {
  await within("page 2 drawn", reader.whenRendered(1));
  await within("settled", reader.settled());
  await observeFor(200, "pdf.js updates again 100 ms after a scroll");
  const { pageIndex, scale } = reader.state.get();
  return {
    pageIndex,
    movedPoints: Math.abs(SHEETS[1][1] - topEdge(reader, 1)),
    fittedWidth:
      (reader.container.clientWidth - FIT_MARGIN) / (scale * PIXELS_PER_POINT),
  };
}

/** On a phone the whole height of page 2 and of the page below it shows. */
async function jump(engine: PdfEngine): Promise<Landing> {
  using mounted = mountFixture(engine, { source: mixedSource() });
  const { reader, element } = mounted;
  addStyle(element, "width: 390px; height: 760px;");
  await within("ready", reader.whenReady());
  await reader.navigate({ pageIndex: 1 });
  return await landingOf(reader);
}

/** Obsidian changes the width of a pane in each frame while its side bars open or close. */
async function resized(
  engine: PdfEngine,
  from: number,
  to: number,
): Promise<Landing> {
  using mounted = mountFixture(engine, {
    source: mixedSource(),
    subpath: "#page=2",
  });
  const { reader, element } = mounted;
  addStyle(element, `width: ${from}px;`);
  await within("ready", reader.whenReady());
  const steps = 12;
  for (let step = 1; step <= steps; step++) {
    addStyle(element, `width: ${from + ((to - from) * step) / steps}px;`);
    await frame();
  }
  return await landingOf(reader);
}

/** Obsidian can take the section of an embed out of its note at any time, also just before the first jump of the reader. */
async function openedOutside(
  engine: PdfEngine,
  putBack: "atOnce" | "later",
): Promise<Landing> {
  using mounted = mountFixture(engine, {
    source: mixedSource(),
    kind: "embed",
    subpath: "#page=2",
  });
  const { reader, element } = mounted;
  const out = nextEvent(reader, "document", () => {
    element.remove();
    return true;
  });
  await within("out of the note", out);
  await within("ready", reader.whenReady());
  if (putBack === "later") {
    // The first frame has a layout without the reader, so its resize observer hears of both moves.
    await frame();
    await frame();
  }
  document.body.append(element);
  if (putBack === "atOnce") reader.reattached();
  return await landingOf(reader);
}

export async function run(): Promise<PlaceReport> {
  installStyles();
  using engine = testEngine();
  return {
    jump: await jump(engine),
    narrowed: await resized(engine, 960, 330),
    widened: await resized(engine, 330, 960),
    openedOutside: {
      atOnce: await openedOutside(engine, "atOnce"),
      later: await openedOutside(engine, "later"),
    },
  };
}
