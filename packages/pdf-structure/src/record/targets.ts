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

function targetAt(page: number, [, kind, ...values]: Destination): PageTarget {
  const { x, y } = PLACES[kind.name] ?? {};
  const place = (at: number | undefined): number | null => {
    const value = at === undefined ? null : values[at];
    return typeof value === "number" ? tenth(value) : null;
  };
  return { page, x: place(x), y: place(y) };
}

function remembered<Value>(
  values: Map<string, Promise<Value>>,
  key: string,
  read: () => Promise<Value>,
): Promise<Value> {
  const known = values.get(key) ?? read();
  values.set(key, known);
  return known;
}

export class TargetReader {
  readonly #document: PdfDocument;
  readonly #named = new Map<string, Promise<PageTarget | null>>();
  readonly #pages = new Map<string, Promise<number | null>>();

  constructor(document: PdfDocument) {
    this.#document = document;
  }

  async targetOf(dest: unknown): Promise<PageTarget | null> {
    if (typeof dest !== "string") return this.#targetAt(dest);
    return remembered(this.#named, dest, async () =>
      this.#targetAt(await this.#document.getDestination(dest)),
    );
  }

  async #targetAt(dest: unknown): Promise<PageTarget | null> {
    // pdf.js gives a destination only after it checked the shape.
    const found = dest as Destination | null | undefined;
    if (!found) return null;
    const page = await this.#pageOf(found[0]);
    return page === null ? null : targetAt(page, found);
  }

  async #pageOf(reference: Destination[0]): Promise<number | null> {
    if (typeof reference === "number") return reference;
    return remembered(this.#pages, `${reference.num} ${reference.gen}`, () =>
      // pdf.js rejects a reference to an object that is not a page.
      this.#document.getPageIndex(reference).catch(() => null),
    );
  }
}

export async function outlineEntries(
  document: PdfDocument,
  targets: TargetReader,
): Promise<OutlineEntry[]> {
  const entries: OutlineEntry[] = [];
  const walk = async (
    items: readonly PdfOutlineItem[],
    parent: number | null,
  ): Promise<void> => {
    for (const { title, dest, items: children } of items) {
      const target = await targets.targetOf(dest);
      const index =
        entries.push({ title: title.normalize("NFC"), parent, target }) - 1;
      await walk(children, index);
    }
  };
  await walk((await document.getOutline()) ?? [], null);
  return entries;
}

export async function pageLinks(
  targets: TargetReader,
  annotations: readonly PdfAnnotation[],
): Promise<PageLink[]> {
  const links: PageLink[] = [];
  for (const { subtype, rect, dest } of annotations) {
    if (subtype !== "Link") continue;
    const target = await targets.targetOf(dest);
    if (!target) continue;
    const [x1, y1, x2, y2] = rectOf(rect);
    links.push({ box: [tenth(x1), tenth(y1), tenth(x2), tenth(y2)], target });
  }
  return links;
}
