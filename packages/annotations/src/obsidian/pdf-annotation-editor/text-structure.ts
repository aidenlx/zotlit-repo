import type { PdfPageSource, Rect, ZoteroChar } from "@zotlit/pdf-structure";
import type { ReaderDocument, TextChar, TextContent } from "@zotlit/reader-api";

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

/** Reads each page one time: the document keeps the text of no page. */
export function readerPageSourceOnce(document_: ReaderDocument): PdfPageSource {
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

const zoteroChars = ({ items }: TextContent): ZoteroChar[] =>
  items.flatMap((item) =>
    "chars" in item ? (item.chars ?? []).map(zoteroChar) : [],
  );

async function requireOpen<A>(read: Promise<A | null>): Promise<A> {
  const value = await read;
  if (value === null)
    throw new Error("The PDF closed before its page was read");
  return value;
}

function zoteroChar(char: TextChar): ZoteroChar {
  const [x1, y1, x2, y2] = char.rect as [number, number, number, number];
  return {
    c: char.c,
    u: char.u,
    rect: [x1, y1, x2, y2],
    fontSize: char.fontSize,
    fontName: char.fontName,
    rotation: char.rotation,
    baseline: char.baseline,
  };
}
