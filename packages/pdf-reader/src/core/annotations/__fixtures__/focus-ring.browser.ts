import type { PaintedPage, PressTab } from "#test/reader.ts";

import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  installStyles,
  mountFixture,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

type Side = "top" | "right" | "bottom" | "left";

export type FocusRingReport = readonly {
  readonly kind: string;
  readonly accentSides: readonly Side[];
}[];

const annotation = (kind: string, rect: string, quads: string) =>
  `<< /Type /Annot /Subtype ${kind} /Rect [${rect}] /QuadPoints [${quads}] >>`;
const LINK =
  "/Link /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >>";
const NOTE = "/C [1 1 0] /T (Reader) /Contents (Note)";

const ANNOTATIONS = [
  annotation(LINK, "72 700 200 740", "72 740 200 740 72 700 200 700"),
  annotation(
    LINK,
    "72 640 300 680",
    "200 680 300 680 200 662 300 662 72 658 160 658 72 640 160 640",
  ),
  annotation(
    `/Highlight ${NOTE}`,
    "72 600 200 620",
    "72 620 200 620 72 600 200 600",
  ),
  annotation(
    `/Highlight ${NOTE}`,
    "72 540 300 580",
    "200 580 300 580 200 562 300 562 72 558 160 558 72 540 160 540",
  ),
  annotation(
    `/Underline ${NOTE}`,
    "72 480 300 520",
    "200 520 300 520 200 502 300 502 72 498 160 498 72 480 160 480",
  ),
].join(" ");

function addObsidianFocusRule(): void {
  const style = document.createElement("style");
  style.textContent = ":focus { outline: none; }";
  document.head.append(style);
}

async function accentSides(
  paintedPage: PaintedPage,
  box: DOMRect,
  color: string,
): Promise<readonly Side[]> {
  const image = new Image();
  image.src = await paintedPage();
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const accent = context.getImageData(0, 0, 1, 1).data.join();
  context.drawImage(image, 0, 0);
  const scale = image.naturalWidth / document.documentElement.clientWidth;
  const isAccent = (x: number, y: number) =>
    context
      .getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1)
      .data.join() === accent;
  const near = (edge: number) =>
    [-2, -1.5, -1, -0.5, 0.5, 1, 1.5].map((by) => edge + by);
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const sides: readonly Side[] = ["top", "right", "bottom", "left"];
  return sides.filter((side) =>
    near(box[side]).some((at) =>
      side === "top" || side === "bottom" ? isAccent(x, at) : isAccent(at, y),
    ),
  );
}

export async function run(
  pressTab: PressTab,
  paintedPage: PaintedPage,
): Promise<FocusRingReport> {
  installStyles();
  addObsidianFocusRule();
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource("annotations.pdf", pagesPdf(1, { 0: ANNOTATIONS })),
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  const page = reader.pageAt(0)!.div;
  await until(
    "the annotations",
    () => page.querySelectorAll(".annotationLayer > section").length >= 5,
  );
  reader.focus();
  const rings: FocusRingReport[number][] = [];
  for (let count = 0; count < 7; count++) {
    await pressTab();
    const section = document.activeElement!.closest(
      ".annotationLayer > section",
    );
    if (!section) continue;
    rings.push({
      kind: section.classList[0]!,
      accentSides: await accentSides(
        paintedPage,
        section.getBoundingClientRect(),
        getComputedStyle(reader.root).getPropertyValue("--zpr-accent"),
      ),
    });
  }
  return rings;
}
