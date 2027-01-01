import type { PressTab } from "#test/reader.ts";

import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  installStyles,
  mountFixture,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export type FocusRingReport = Readonly<Record<string, string>>;

const LINK =
  "<< /Type /Annot /Subtype /Link /Rect [72 700 200 740] /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >> >>";
const HIGHLIGHT =
  "<< /Type /Annot /Subtype /Highlight /Rect [72 600 200 620] /QuadPoints [72 620 200 620 72 600 200 600] /C [1 1 0] /T (Reader) /Contents (Note) >>";

function addObsidianFocusRule(): void {
  const style = document.createElement("style");
  style.textContent = ":focus { outline: none; }";
  document.head.append(style);
}

export async function run(pressTab: PressTab): Promise<FocusRingReport> {
  installStyles();
  addObsidianFocusRule();
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource(
      "annotations.pdf",
      pagesPdf(1, { 0: `${LINK} ${HIGHLIGHT}` }),
    ),
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  const page = reader.pageAt(0)!.div;
  await until(
    "the link and the highlight",
    () => page.querySelectorAll(".annotationLayer > section").length >= 2,
  );
  reader.focus();
  const rings: Record<string, string> = {};
  for (let count = 0; count < 4; count++) {
    await pressTab();
    const focused = document.activeElement!;
    const annotation = focused.closest(".annotationLayer > section");
    if (!annotation) continue;
    const { outlineStyle, outlineWidth } = getComputedStyle(focused);
    rings[annotation.classList[0]!] = `${outlineWidth} ${outlineStyle}`;
  }
  return rings;
}
