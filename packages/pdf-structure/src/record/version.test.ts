import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { encodeRecord, RECORD_VERSION } from "@zotlit/db/pdf-record";
import { getDocument, GlobalWorkerOptions } from "@zotlit/pdfjs/lib";
import { buildPdf, contentStream } from "@zotlit/scripts/fixture/pdf-writer";

import { extractPageStructure } from "./extract.ts";

GlobalWorkerOptions.workerSrc = import.meta.resolve("@zotlit/pdfjs/worker");

const ASSETS = new URL("../../../scripts/lib/fixture/assets/", import.meta.url);

const PDFS = [
  "ioannidis-2005/ioannidis-2005.pdf",
  "rougier-2014/rougier-2014.pdf",
  "pdf-reader/chrome.pdf",
  "pdf-parity/pdf-parity-layout.pdf",
];

const text = (
  value: string,
  [x, y]: readonly [x: number, y: number],
  { font = "F1", size = 10 } = {},
): string => `BT /${font} ${size} Tf ${x} ${y} Td (${value}) Tj ET`;

const tagged = (role: string, mcid: number, content: string): string =>
  `/${role} << /MCID ${mcid} >> BDC ${content} EMC`;

const FONT_NAMES = [
  "Helvetica",
  "CMBX10",
  "CMTI10",
  "ABCDEF+Myriad-BoldIt",
  "AdvOT-B",
  "Univers-Obliq",
];

const ACCENT_TO_UNICODE =
  "/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <65> <0065> <39> <0301> endbfchar endcmap end";

const FIRST_PAGE = [
  tagged("H1", 0, text("Title", [72, 740], { size: 20 })),
  tagged("Caption", 1, text("Figure 1", [72, 710])),
  tagged("TD", 2, text("Cell", [72, 690])),
  tagged("LBody", 3, text("Item", [72, 670])),
  ...FONT_NAMES.map((_, at) =>
    text("Style", [72, 650 - at * 20], { font: `F${at + 1}` }),
  ),
  text("Baseline", [72, 500]),
  text("a", [130, 500.9]),
  text("b", [140, 501.5]),
  text("12", [150, 504], { size: 7 }),
  ...[0, 0.1, 0.2, 0.3].map((shift) => text("n", [72 + shift, 480])),
  text("nn", [78, 482]),
  text("n", [90, 485]),
  text("eee", [72, 460], { font: "F7" }),
  text("9", [88.7, 464], { font: "F7" }),
  text("A word that the line end di-", [72, 440]),
  text("vides, and a dash -", [72, 428]),
  text("after a space.", [72, 416]),
  `3 Tr ${text("Hidden", [72, 390])} 7 Tr ${text("Clipped", [72, 370])}`,
  `q 0 0 10 10 re W n 0 Tr ${text("Outside the clip", [72, 350])} Q`,
].join("\n");

const annotation = (left: number, action: string): string =>
  `<< /Type /Annot /Subtype /Link /Rect [${left}.04 100.06 ${left + 9}.26 110.17] ${action} >>`;

const web = (url: string): string => `/A << /S /URI /URI (${url}) >>`;

const ANNOTATIONS = [
  annotation(72, web("https://doi.org/10.1000/ABC.12")),
  annotation(82, web("https://example.org/doi/10.1000/xyz.3/full?view=1")),
  annotation(92, web("https://doi.org/10.1016/s0140-6736\\(05\\).")),
  annotation(102, "/Dest [@page0 /XYZ 72.04 650.26 0]"),
  annotation(112, "/Dest [@page0 /FitH 500]"),
  annotation(122, "/Dest [@page0 /FitR 10 20 30 40]"),
  annotation(132, "/Dest [@page0 /Fit]"),
];

/** Fills more than one stored part, and has more pages than the label detection reads. */
const PAGE_COUNT = 34;

const element = (parent: string, role: string, kids: string): string =>
  `<< /Type /StructElem /S /${role} /P @${parent} /Pg @page0 /K ${kids} >>`;

const PAGES = Array.from({ length: PAGE_COUNT }, (_, at) => at);

const FONTS: readonly (readonly [name: string, object: string])[] = [
  ...FONT_NAMES.map((name) => [name, ""] as const),
  ["Helvetica", "/ToUnicode @accents"] as const,
].map(([name, more], at) => [
  `F${at + 1}`,
  `<< /Type /Font /Subtype /Type1 /BaseFont /${name} ${more} >>`,
]);

const PAGE_FONTS = FONTS.map(([name]) => `/${name} @${name}`).join(" ");

const OBJECTS: Readonly<Record<string, string>> = {
  catalog:
    "<< /Type /Catalog /Pages @pages /MarkInfo << /Marked true >> /StructTreeRoot @tree /Outlines @outline >>",
  pages: `<< /Type /Pages /Count ${PAGE_COUNT} /Kids [${PAGES.map((at) => `@page${at}`).join(" ")}] >>`,
  ...Object.fromEntries(
    PAGES.flatMap((at) => [
      [
        `page${at}`,
        `<< /Type /Page /Parent @pages /MediaBox [0 0 612 792] /Contents @content${at} /Resources << /Font << ${PAGE_FONTS} >> >> ${at === 0 ? `/StructParents 0 /Annots [${ANNOTATIONS.join(" ")}]` : "/Rotate 90"} >>`,
      ],
      [
        `content${at}`,
        contentStream(
          `${at === 0 ? FIRST_PAGE : text(`Words of page ${at}`, [72, 700])}\n${text(String(at + 101), [300, 40])}`,
        ),
      ],
    ]),
  ),
  ...Object.fromEntries(FONTS),
  accents: contentStream(ACCENT_TO_UNICODE),
  tree: "<< /Type /StructTreeRoot /K @document /ParentTree @parents /ParentTreeNextKey 1 >>",
  document: element("tree", "Document", "[@heading @figure @table @item]"),
  heading: element("document", "H1", "0"),
  figure: element("document", "Figure", "@caption"),
  caption: element("figure", "Caption", "1"),
  table: element("document", "Table", "@cell"),
  cell: element("table", "TD", "2"),
  item: element("document", "LBody", "3"),
  parents: "<< /Nums [0 [@heading @caption @cell @item]] >>",
  outline: "<< /Type /Outlines /First @part /Last @part /Count 1 >>",
  part: "<< /Title (Part) /Parent @outline /First @chapter /Last @chapter /Count 1 /Dest [@page0 /XYZ 0 740 0] >>",
  chapter: `<< /Title (Chapter) /Parent @part /Dest [@page${PAGE_COUNT - 1} /FitV 72] >>`,
};

function withReferenceNumbers(
  objects: Readonly<Record<string, string>>,
): string[] {
  const names = Object.keys(objects);
  return Object.values(objects).map((object) =>
    object.replaceAll(
      /@\w+/g,
      (name) => `${names.indexOf(name.slice(1)) + 1} 0 R`,
    ),
  );
}

const MADE_PDF = buildPdf(withReferenceNumbers(OBJECTS));

async function storedFormOf(pdf: Uint8Array): Promise<string> {
  const task = getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
  try {
    const record = await extractPageStructure(await task.promise);
    return encodeRecord({ ...record, version: 0 }).join("\n");
  } finally {
    await task.destroy();
  }
}

it("pins the stored record of a PDF to its version", async () => {
  const pdfs = await Promise.all(
    PDFS.map((pdf) => readFile(fileURLToPath(new URL(pdf, ASSETS)))),
  );
  const hash = createHash("sha256");
  for (const stored of await Promise.all([...pdfs, MADE_PDF].map(storedFormOf)))
    hash.update(stored);

  expect(
    { version: RECORD_VERSION, stored: hash.digest("hex").slice(0, 16) },
    "The stored record of a PDF changed. If a release has this RECORD_VERSION, raise it in packages/db/src/pdf-record/types.ts, so that the plugin reads each PDF again; if not, keep it. Then write the version and the new hash here.",
  ).toEqual({ version: 1, stored: "41a69253d3fd9e15" });
});
