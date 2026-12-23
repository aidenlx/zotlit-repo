import type { PdfPageSource, Rect } from "@zotlit/pdf-structure";
import { zoteroChars } from "@zotlit/pdf-structure";
import type { ReaderDocument } from "@zotlit/reader-api";

export function readerPageSource(document_: ReaderDocument): PdfPageSource {
  return {
    numPages: document_.proxy.numPages,
    getViewBox: async (pageIndex) => {
      const [left = 0, bottom = 0, right = 0, top = 0] = (
        await requireOpen(document_.page(pageIndex))
      ).view;
      const box: Rect = [left, bottom, right, top];
      return box;
    },
    getChars: async (pageIndex) =>
      zoteroChars(await requireOpen(document_.textContent(pageIndex))),
    getCatalogPageLabels: () => document_.proxy.getPageLabels(),
  };
}

export function uncachedReaderPageSource(
  document_: ReaderDocument,
): PdfPageSource {
  return {
    ...readerPageSource(document_),
    getChars: async (pageIndex) => {
      const page = await requireOpen(document_.page(pageIndex));
      const content = await page.getTextContent({ includeChars: true });
      page.cleanup();
      return zoteroChars(content);
    },
  };
}

async function requireOpen<A>(read: Promise<A | null>): Promise<A> {
  const value = await read;
  if (value === null)
    throw new Error("The PDF closed before its page was read");
  return value;
}
