import type { Rect, StructuredChar } from "#chars.ts";

import type {
  PageFacts,
  PageGraphics,
  PageStructureRecord,
  ReadPage,
} from "@zotlit/db/pdf-record";
import { RECORD_SCHEMA_VERSION } from "@zotlit/db/pdf-record";
import { failureFacts } from "@zotlit/shared/log-text";
import { logLibrary } from "@zotlit/shared/logging";

import { doiLinks } from "./dois.ts";
import { graphicBoxes } from "./graphics.ts";
import { FontList, pageLines, taggedChars, textQuality } from "./lines.ts";
import type { PdfDocument, PdfPage } from "./source.ts";
import { rectOf } from "./source.ts";
import { pageTags } from "./tags.ts";
import { outlineEntries, pageLinks } from "./targets.ts";

import { structureChars } from "#chars.ts";
import { extractPageLabels } from "#page-label.ts";

/** The version of the values: raise it when the same PDF gives another record of the same shape. */
export const RECORD_EXTRACTOR_VERSION = 1;

/** In milliseconds. The slowest of 4377 sample pages took 1200 ms on a busy Mac. */
const GRAPHICS_TIME_LIMIT = 5000;

/** A printed table of contents is at the start, and a short document has no use for its links. */
const LINK_PAGES = 20;
const LONG_DOCUMENT_PAGES = 50;

/** `extractPageLabels` reads the first 25 pages, with the 2 pages after the last of them. */
const LABEL_PAGES = 27;

interface LabelPage {
  readonly view: Rect;
  readonly chars: readonly StructuredChar[];
}

const FAILED_PAGE: LabelPage = { view: [0, 0, 0, 0], chars: [] };

/** `AnnotationMode.DISABLE` of pdf.js. */
const NO_ANNOTATIONS = 0;

export interface RecordOptions {
  /** The MD5 of the file, in hex. */
  readonly contentHash: string;
  /**
   * The longest time to read the graphics of one page, in milliseconds, or null
   * for no limit. With a limit, two computers can give different records.
   */
  readonly graphicsTimeLimit?: number | null;
  /** Runs after each page, also in the label detection, so that the caller can free the thread, or stop the read with an error. */
  readonly pause?: () => Promise<void>;
}

/** Gives null when the time limit ends first. */
async function within<T>(
  work: Promise<T>,
  milliseconds: number | null,
): Promise<T | null> {
  if (milliseconds === null) return work;
  const { promise: late, resolve } = Promise.withResolvers<null>();
  const timer = setTimeout(() => resolve(null), milliseconds);
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const logFailure = (message: string, pageIndex: number, error: unknown): void =>
  logLibrary({
    level: "warn",
    category: ["zotlit", "pdf-structure"],
    message,
    properties: { pageIndex, failure: failureFacts(error) },
  });

async function pageGraphics(
  page: PdfPage,
  pageIndex: number,
  timeLimit: number | null,
): Promise<PageGraphics> {
  try {
    const operators = await within(
      page.getOperatorList({ annotationMode: NO_ANNOTATIONS }),
      timeLimit,
    );
    return operators
      ? { status: "read", boxes: graphicBoxes(operators) }
      : { status: "time-limit", boxes: [] };
  } catch (error) {
    logFailure("Did not read the graphics of a PDF page", pageIndex, error);
    return { status: "failed", boxes: [] };
  }
}

/** Reads the facts of each page of one PDF. */
export async function extractPageStructure(
  document: PdfDocument,
  {
    contentHash,
    graphicsTimeLimit = GRAPHICS_TIME_LIMIT,
    pause = async () => {},
  }: RecordOptions,
): Promise<PageStructureRecord> {
  const fonts = new FontList();
  const labelPages: LabelPage[] = [];
  const hasLinks = document.numPages > LONG_DOCUMENT_PAGES;

  /** A link that cannot be read must not cost the text of its page. */
  const linkFacts = async (
    page: PdfPage,
    pageIndex: number,
  ): Promise<Pick<ReadPage, "links" | "dois">> => {
    try {
      const annotations = await page.getAnnotations({ intent: "display" });
      return {
        links:
          hasLinks && pageIndex < LINK_PAGES
            ? await pageLinks(document, annotations)
            : null,
        dois: doiLinks(annotations),
      };
    } catch (error) {
      logFailure("Did not read the links of a PDF page", pageIndex, error);
      return { links: null, dois: null };
    }
  };

  const readPage = async (pageIndex: number): Promise<PageFacts> => {
    const page = await document.getPage(pageIndex + 1);
    const { items } = await page.getTextContent({
      includeChars: true,
      includeMarkedContent: true,
    });
    const view = rectOf(page.view);
    const { chars } = structureChars(pageIndex, view, taggedChars(items));
    if (pageIndex < LABEL_PAGES) labelPages[pageIndex] = { view, chars };
    const { lines, linesOfMcid } = pageLines(chars, fonts);
    const facts: PageFacts = {
      status: "read",
      view,
      rotate: page.rotate,
      userUnit: page.userUnit,
      quality: textQuality(chars),
      lines,
      tags: pageTags(await page.getStructTree(), linesOfMcid),
      graphics: await pageGraphics(page, pageIndex, graphicsTimeLimit),
      ...(await linkFacts(page, pageIndex)),
    };
    // pdf.js also cleans a page whose operators are still on their way, after the last one.
    page.cleanup();
    return facts;
  };

  const pages: PageFacts[] = [];
  for (let pageIndex = 0; pageIndex < document.numPages; pageIndex++) {
    pages.push(
      await readPage(pageIndex).catch((error: unknown) => {
        logFailure("Did not read a PDF page", pageIndex, error);
        return { status: "failed" as const };
      }),
    );
    await pause();
  }
  // After the pages, so that a document that closed during the read gives an error, not a record of failed pages.
  const outline = await outlineEntries(document);
  const pageLabels = await document.getPageLabels();
  const labelPage = (pageIndex: number) => labelPages[pageIndex] ?? FAILED_PAGE;
  const detectedLabels = await extractPageLabels(
    {
      numPages: document.numPages,
      getViewBox: async (pageIndex) => labelPage(pageIndex).view,
      getCatalogPageLabels: async () => pageLabels,
    },
    async (pageIndex) => {
      await pause();
      return labelPage(pageIndex).chars;
    },
  );
  const markInfo = await document.getMarkInfo();
  return {
    schemaVersion: RECORD_SCHEMA_VERSION,
    extractorVersion: RECORD_EXTRACTOR_VERSION,
    contentHash,
    tagged: markInfo instanceof Map && markInfo.get("Marked") === true,
    pageLabels,
    detectedLabels,
    fonts: fonts.fonts,
    outline,
    pages,
  };
}
