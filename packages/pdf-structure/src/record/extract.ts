import type { Rect, StructuredChar } from "#chars.ts";

import type {
  PageFacts,
  PageStructureRecord,
  ReadPage,
} from "@zotlit/db/pdf-record";
import { RECORD_VERSION } from "@zotlit/db/pdf-record";
import { failureFacts } from "@zotlit/shared/log-text";
import { logLibrary } from "@zotlit/shared/logging";

import { doiLinks } from "./dois.ts";
import { FontList, pageLines, taggedChars, textQuality } from "./lines.ts";
import type { PdfDocument, PdfPage } from "./source.ts";
import { rectOf } from "./source.ts";
import { pageTags } from "./tags.ts";
import { outlineEntries, pageLinks, TargetReader } from "./targets.ts";

import { structureChars } from "#chars.ts";
import { extractPageLabels } from "#page-label.ts";

const LABEL_PAGES = 27;

interface LabelPage {
  readonly view: Rect;
  readonly chars: readonly StructuredChar[];
}

const FAILED_PAGE: LabelPage = { view: [0, 0, 0, 0], chars: [] };

export interface RecordOptions {
  /** The MD5 of the file, in hex. */
  readonly contentHash: string;
  /** Runs after each page, also in the label detection, so that the caller can free the thread, or stop the read with an error. */
  readonly pause?: () => Promise<void>;
}

const logFailure = (message: string, pageIndex: number, error: unknown): void =>
  logLibrary({
    level: "warn",
    category: ["zotlit", "pdf-structure"],
    message,
    properties: { pageIndex, failure: failureFacts(error) },
  });

export async function extractPageStructure(
  document: PdfDocument,
  { contentHash, pause = async () => {} }: RecordOptions,
): Promise<PageStructureRecord> {
  const fonts = new FontList();
  const labelPages: LabelPage[] = [];
  const targets = new TargetReader(document);

  const linkFacts = async (
    page: PdfPage,
    pageIndex: number,
  ): Promise<Pick<ReadPage, "links" | "dois">> => {
    try {
      const annotations = await page.getAnnotations({ intent: "display" });
      return {
        links: await pageLinks(targets, annotations),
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
      ...(await linkFacts(page, pageIndex)),
    };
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
  const outline = await outlineEntries(document, targets);
  const pageLabels = await document.getPageLabels();
  const labelPage = (pageIndex: number) => labelPages[pageIndex] ?? FAILED_PAGE;
  // Zotero counts the pages from 1 when the file gives no label and the pages
  // print none. With an empty label for each page it gives those back.
  const givenLabels =
    pageLabels ?? Array.from({ length: document.numPages }, () => "");
  const labels = await extractPageLabels(
    {
      numPages: document.numPages,
      getViewBox: async (pageIndex) => labelPage(pageIndex).view,
      getCatalogPageLabels: async () => givenLabels,
    },
    async (pageIndex) => {
      await pause();
      return labelPage(pageIndex).chars;
    },
  );
  const markInfo = await document.getMarkInfo();
  return {
    version: RECORD_VERSION,
    contentHash,
    tagged: markInfo instanceof Map && markInfo.get("Marked") === true,
    pageLabels,
    detectedLabels: labels.every((label, page) => label === givenLabels[page])
      ? null
      : labels,
    fonts: fonts.fonts,
    outline,
    pages,
  };
}
