import { readFile } from "node:fs/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { fingerprint } from "./fingerprint.mjs";

const { pdf: pdfPath } = await yargs(hideBin(process.argv))
  .command(
    "$0 <pdf>",
    "Print the text structure that Zotero's pdf.js gives for a PDF, as JSON.",
  )
  .positional("pdf", {
    type: "string",
    demandOption: true,
    describe: "the PDF file",
  })
  .strict()
  .version(false)
  .parse();

globalThis.DOMMatrix ??= class DOMMatrix {};
globalThis.Path2D ??= class Path2D {};
Math.sumPrecise ??= (values) => values.reduce((sum, value) => sum + value, 0);

const src = `${process.env.ZOTLIT_ZOTERO_CHECKOUT}/reader/pdfjs/pdf.js/src`;

const { GlobalWorkerOptions } = await import(
  `${src}/display/worker_options.js`
);
GlobalWorkerOptions.workerSrc = `${src}/pdf.worker.js`;

const { getDocument } = await import(`${src}/pdf.js`);
const { getStructuredChars } = await import(`${src}/core/module/structure.js`);
const { getPageLabels } = await import(`${src}/core/module/page-label.js`);

const data = new Uint8Array(await readFile(pdfPath));
const pdfDocument = await getDocument({
  data,
  useWorkerFetch: false,
  isEvalSupported: false,
}).promise;

const catalogPageLabels = await pdfDocument.getPageLabels();

const pages = [];
for (let pageIndex = 0; pageIndex < pdfDocument.numPages; pageIndex++) {
  const page = await pdfDocument.getPage(pageIndex + 1);
  const { items } = await page.getTextContent();
  pages.push({
    viewBox: page.view,
    items: items
      .filter((item) => item.chars?.length)
      .map(({ chars }) => ({
        chars: chars.map(
          ({ c, u, rect, fontSize, fontName, rotation, baseline }) => ({
            c,
            u,
            rect,
            fontSize,
            fontName,
            rotation,
            baseline,
          }),
        ),
      })),
  });
}

const structured = pages.map(({ items }) =>
  getStructuredChars(
    items.flatMap((item) => item.chars.map((c) => ({ ...c }))),
  ),
);

for (const [pageIndex, chars] of structured.entries()) {
  for (const char of chars) char.pageIndex = pageIndex;
}

const pageLabels = await getPageLabels(
  {
    catalog: { numPages: pdfDocument.numPages, pageLabels: null },
    pdfManager: { ensureCatalog: () => catalogPageLabels },
    getPage: async (pageIndex) => ({ view: pages[pageIndex].viewBox }),
  },
  (pageIndex) => Promise.resolve(structured[pageIndex]),
);

process.stdout.write(
  JSON.stringify({
    numPages: pdfDocument.numPages,
    catalogPageLabels,
    pageLabels,
    pages: pages.map(({ viewBox, items }, pageIndex) => ({
      viewBox,
      items,
      structured: structured[pageIndex].map(fingerprint),
    })),
  }),
);
