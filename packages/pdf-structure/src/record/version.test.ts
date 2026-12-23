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

const element = (parent: number, tag: string, kids: string) =>
  `<< /Type /StructElem /S /${tag} /P ${parent} 0 R /Pg 3 0 R /K ${kids} >>`;

const TAGGED_PDF = buildPdf([
  "<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> /StructTreeRoot 5 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /StructParents 0 /Contents 4 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>",
  contentStream(
    "/H1 << /MCID 0 >> BDC BT /F1 20 Tf 72 700 Td (Title) Tj ET EMC /Caption << /MCID 1 >> BDC BT /F1 10 Tf 72 640 Td (Figure 1) Tj ET EMC",
  ),
  "<< /Type /StructTreeRoot /K 6 0 R /ParentTree 10 0 R /ParentTreeNextKey 1 >>",
  element(5, "Document", "[7 0 R 8 0 R]"),
  element(6, "H1", "0"),
  element(6, "Figure", "9 0 R"),
  element(8, "Caption", "1"),
  "<< /Nums [0 [7 0 R 9 0 R]] >>",
]);

async function storedFormOf(pdf: Uint8Array): Promise<string> {
  const task = getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
  try {
    const record = await extractPageStructure(await task.promise, {
      contentHash: "",
    });
    return encodeRecord({ ...record, version: 0 }).join("\n");
  } finally {
    await task.destroy();
  }
}

it("has another version when the stored record of a PDF changes", async () => {
  const pdfs = await Promise.all(
    PDFS.map((pdf) => readFile(fileURLToPath(new URL(pdf, ASSETS)))),
  );
  const hash = createHash("sha256");
  for (const stored of await Promise.all(
    [...pdfs, TAGGED_PDF].map(storedFormOf),
  ))
    hash.update(stored);

  expect(
    { version: RECORD_VERSION, stored: hash.digest("hex").slice(0, 16) },
    "The stored record of a PDF changed. Raise RECORD_VERSION in packages/db/src/pdf-record/types.ts, so that the plugin reads each PDF again. Then write the new version and hash here.",
  ).toEqual({ version: 2, stored: "f73df748a93dfee1" });
});
