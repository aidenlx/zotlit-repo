import type { PageFacts, PageStructureRecord } from "@zotlit/db/pdf-record";

import { contentsAnchors, tagAnchors } from "./anchors.ts";
import type { GeneratedEntry } from "./decode.ts";
import { decodeOutline } from "./decode.ts";
import { featureSource, pageFeatures } from "./features.ts";
import type { OutlinePage } from "./layout.ts";
import type { OutlineModel } from "./model.ts";
import { headingLines } from "./model.ts";

export type { GeneratedEntry } from "./decode.ts";
export type { OutlineModel, OutlineModelFiles } from "./model.ts";
export { loadOutlineModel } from "./model.ts";

/** A page that is not read stays in the list, so that each page keeps its index. */
const UNREAD_PAGE: OutlinePage = {
  view: [0, 0, 0, 0],
  lines: [],
  tags: [],
  links: [],
};

const outlinePage = (page: PageFacts): OutlinePage =>
  page.status === "read" ? page : UNREAD_PAGE;

/**
 * Generates the outline of a PDF in reading order, each parent before its
 * children. It does not read `record.outline`: a PDF with bookmarks needs no
 * generated outline. Each step is short, so the caller can do other work
 * between two steps.
 */
export function* generateOutline(
  record: PageStructureRecord,
  model: OutlineModel,
): Generator<void, GeneratedEntry[]> {
  const pages = record.pages.map(outlinePage);
  const source = yield* featureSource(pages, record.fonts);
  const headings: boolean[][] = [];
  for (const pageIndex of pages.keys()) {
    const features = yield* pageFeatures(source, pageIndex);
    headings.push(yield* headingLines(model, features));
  }
  const contents = yield* contentsAnchors(pages, record);
  for (const [pageIndex, listStart] of contents.listStarts)
    headings[pageIndex]!.fill(false, listStart);
  return decodeOutline({
    pages,
    fonts: record.fonts,
    headings,
    anchors: [...tagAnchors(pages), ...contents.anchors],
  });
}
