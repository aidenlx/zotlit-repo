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

/** In reading order, each parent before its children. The caller leaves out a PDF that has bookmarks. */
export function generateOutline(
  record: PageStructureRecord,
  model: OutlineModel,
): GeneratedEntry[] {
  const pages = record.pages.map(outlinePage);
  const source = featureSource(pages, record.fonts);
  const headings: boolean[][] = [];
  for (const pageIndex of pages.keys()) {
    const features = pageFeatures(source, pageIndex);
    headings.push(headingLines(model, features));
  }
  const contents = contentsAnchors(pages, record);
  for (const [pageIndex, listStart] of contents.listStarts)
    headings[pageIndex]!.fill(false, listStart);
  return decodeOutline({
    pages,
    fonts: record.fonts,
    headings,
    anchors: [...tagAnchors(pages), ...contents.anchors],
  });
}
