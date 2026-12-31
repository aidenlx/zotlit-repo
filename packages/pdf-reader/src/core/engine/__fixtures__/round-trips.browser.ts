import { createPdfEngine } from "#/core/index.ts";
import { TEST_PLATFORM } from "#test/data.ts";
import { layoutPdf } from "#test/layout-pdf.ts";
import { TEST_PDFJS_DATA } from "#test/pdfjs-data.ts";

export interface RoundTrips {
  readonly headAndTailTogether: boolean;
  readonly beforeFirstPage: number;
  readonly laterPages: number;
}

async function draw(
  document: Awaited<ReturnType<ReturnType<typeof createPdfEngine>["load"]>>,
  index: number,
): Promise<void> {
  const page = await document.page(index);
  if (!page) throw new Error(`page ${index + 1} is missing`);
  const viewport = page.getViewport({ scale: 1 });
  const canvas = window.document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
}

export async function run(): Promise<RoundTrips> {
  const bytes = layoutPdf("front");
  const asked: number[] = [];
  let inFlight = 0;
  let together = false;
  using engine = createPdfEngine({
    idPrefix: "r",
    data: TEST_PDFJS_DATA,
    platform: TEST_PLATFORM,
  });
  await using document = await engine.load({
    kind: "ranged",
    key: "front.pdf",
    name: "front.pdf",
    size: bytes.length,
    read: async (offset, length) => {
      asked.push(offset);
      inFlight++;
      if (inFlight > 1 && asked.length === 2) together = true;
      await Promise.resolve();
      inFlight--;
      return bytes.slice(offset, offset + length);
    },
  });
  await draw(document, 0);
  const beforeFirstPage = asked.length;
  for (let index = 1; index <= 10; index++) await draw(document, index);
  return {
    headAndTailTogether: together && asked[1]! > bytes.length / 2,
    beforeFirstPage,
    laterPages: asked.length - beforeFirstPage,
  };
}
