import type { OutlineEntry, PageLink, PageTarget } from "@zotlit/db/pdf-record";

import type { PdfAnnotation, PdfDocument, PdfOutlineItem } from "./source.ts";
import { rectOf, tenth } from "./source.ts";

/** The places of x and y among the values of a destination, by its kind. `Fit` and `FitB` have none. */
const PLACES: Readonly<Record<string, { x?: number; y?: number }>> = {
  XYZ: { x: 0, y: 1 },
  FitH: { y: 0 },
  FitBH: { y: 0 },
  FitV: { x: 0 },
  FitBV: { x: 0 },
  FitR: { x: 0, y: 3 },
};

type Destination = readonly [
  page: number | { num: number; gen: number },
  kind: { readonly name: string },
  ...values: (number | null)[],
];

/** Null when there is no destination in this document, such as for a web link, or when its name or its page is not in the document. */
async function targetOf(
  document: PdfDocument,
  dest: unknown,
): Promise<PageTarget | null> {
  // pdf.js gives a destination only after it checked the shape.
  const found = (
    typeof dest === "string" ? await document.getDestination(dest) : dest
  ) as Destination | null | undefined;
  if (!found) return null;
  const [reference, kind, ...values] = found;
  const page =
    typeof reference === "number"
      ? reference
      : // pdf.js rejects a reference to an object that is not a page.
        await document.getPageIndex(reference).catch(() => null);
  if (page === null) return null;
  const { x, y } = PLACES[kind.name] ?? {};
  const place = (at: number | undefined): number | null => {
    const value = at === undefined ? null : values[at];
    return typeof value === "number" ? tenth(value) : null;
  };
  return {
    page,
    x: place(x),
    y: place(y),
  };
}

/** All entries, each parent before its children. An entry with no target stays. */
export async function outlineEntries(
  document: PdfDocument,
): Promise<OutlineEntry[]> {
  const entries: OutlineEntry[] = [];
  const walk = async (
    items: readonly PdfOutlineItem[],
    parent: number | null,
  ): Promise<void> => {
    for (const { title, dest, items: children } of items) {
      const target = await targetOf(document, dest);
      const index =
        entries.push({ title: title.normalize("NFC"), parent, target }) - 1;
      await walk(children, index);
    }
  };
  await walk((await document.getOutline()) ?? [], null);
  return entries;
}

export async function pageLinks(
  document: PdfDocument,
  annotations: readonly PdfAnnotation[],
): Promise<PageLink[]> {
  const links: PageLink[] = [];
  for (const { subtype, rect, dest } of annotations) {
    if (subtype !== "Link") continue;
    const target = await targetOf(document, dest);
    if (!target) continue;
    const [x1, y1, x2, y2] = rectOf(rect);
    links.push({ box: [tenth(x1), tenth(y1), tenth(x2), tenth(y2)], target });
  }
  return links;
}
