import type { ReaderViewer } from "#/core/viewer/viewer.ts";
import type { PDFDocumentProxy, PDFPageProxy, TextContent } from "#/pdfjs.ts";

export interface ReaderDocument {
  readonly proxy: Pick<
    PDFDocumentProxy,
    | "numPages"
    | "getPage"
    | "getPageLabels"
    | "getPageIndex"
    | "getDestination"
    | "getOutline"
    | "getMarkInfo"
    | "getOptionalContentConfig"
  >;
  readonly ownerDocument: Document;
  readonly fingerprint: string;
  readonly key: string;
  current(): boolean;
  bytes(): Promise<Uint8Array | null>;
  page(pageIndex: number): Promise<PDFPageProxy | null>;
  textContent(this: void, pageIndex: number): Promise<TextContent | null>;
}

export interface HeadlessDocument extends ReaderDocument, AsyncDisposable {
  readonly knownMd5: string | null;
  readMd5(): Promise<string | null>;
  openIn(viewer: ReaderViewer): void;
}

export interface ManagedDocument {
  readonly document: ReaderDocument;
  retire(): void;
}

function whileLive(
  live: () => boolean,
): <A>(read: () => Promise<A>) => Promise<A | null> {
  return async (read) => {
    if (!live()) return null;
    try {
      const value = await read();
      return live() ? value : null;
    } catch (error) {
      if (!live()) return null;
      throw error;
    }
  };
}

export function holdDocument(inner: ReaderDocument): ManagedDocument {
  let live = true;
  const whileHeld = whileLive(() => live);
  return {
    document: {
      proxy: inner.proxy,
      ownerDocument: inner.ownerDocument,
      fingerprint: inner.fingerprint,
      key: inner.key,
      current: () => live && inner.current(),
      bytes: () => whileHeld(() => inner.bytes()),
      page: (pageIndex) => whileHeld(() => inner.page(pageIndex)),
      textContent: (pageIndex) => whileHeld(() => inner.textContent(pageIndex)),
    },
    retire: () => {
      live = false;
    },
  };
}

export function manageDocument(
  proxy: PDFDocumentProxy,
  { ownerDocument, key }: Pick<ReaderDocument, "ownerDocument" | "key">,
  bytes: () => Promise<Uint8Array | null>,
): ManagedDocument {
  let live = true;
  const texts = new Map<number, Promise<TextContent>>();
  const whileCurrent = whileLive(() => live);
  const text = (pageIndex: number): Promise<TextContent> => {
    let cached = texts.get(pageIndex);
    if (!cached) {
      const read = proxy
        .getPage(pageIndex + 1)
        .then((page) => page.getTextContent({ includeChars: true }));
      void read.catch(() => texts.delete(pageIndex));
      texts.set(pageIndex, read);
      cached = read;
    }
    return cached;
  };
  return {
    document: {
      proxy,
      ownerDocument,
      fingerprint: proxy.fingerprints[0]!,
      key,
      current: () => live,
      bytes: () => whileCurrent(bytes),
      page: (pageIndex) => whileCurrent(() => proxy.getPage(pageIndex + 1)),
      textContent: (pageIndex) => whileCurrent(() => text(pageIndex)),
    },
    retire: () => {
      live = false;
      texts.clear();
    },
  };
}
