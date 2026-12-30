import { readFile } from "node:fs/promises";

import type {
  Rect,
  StructuredChar,
  ZoteroChar,
} from "@zotlit/zotero-pdf-structure/oracle";
import {
  getDocument,
  getPageLabels,
  getStructuredChars,
} from "@zotlit/zotero-pdf-structure/oracle";

export interface OraclePage {
  readonly viewBox: Rect;
  readonly chars: readonly ZoteroChar[];
  readonly structured: readonly StructuredChar[];
}

export interface Oracle {
  readonly numPages: number;
  readonly catalogPageLabels: readonly string[] | null;
  readonly pageLabels: readonly string[];
  readonly pages: readonly OraclePage[];
}

export async function askZotero(file: string): Promise<Oracle> {
  const pdf = await getDocument({
    data: new Uint8Array(await readFile(file)),
    useWorkerFetch: false,
    isEvalSupported: false,
  }).promise;
  const pages: OraclePage[] = [];
  for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex++) {
    const page = await pdf.getPage(pageIndex + 1);
    const { items } = await page.getTextContent();
    const chars = items.flatMap((item) => item.chars ?? []);
    const structured = getStructuredChars(chars.map((char) => ({ ...char })));
    for (const char of structured) char.pageIndex = pageIndex;
    pages.push({ viewBox: page.view, chars, structured });
  }
  const catalogPageLabels = await pdf.getPageLabels();
  const pageLabels = await getPageLabels(
    {
      catalog: { numPages: pdf.numPages, pageLabels: null },
      pdfManager: { ensureCatalog: () => Promise.resolve(catalogPageLabels) },
      getPage: (pageIndex) =>
        Promise.resolve({ view: pages[pageIndex]!.viewBox }),
    },
    (pageIndex) => Promise.resolve(pages[pageIndex]!.structured),
  );
  return { numPages: pdf.numPages, catalogPageLabels, pageLabels, pages };
}
