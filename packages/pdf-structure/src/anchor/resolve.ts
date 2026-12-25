import type {
  AnchorResolution,
  DurableAnchor,
  PdfLocator,
  UnresolvableReason,
} from "@zotlit/shared/anchor";

import { CONTEXT_GATE, CONTEXT_PER_EDIT, fuzzyHits } from "./fuzzy.ts";
import type { Hit, Quote } from "./match.ts";
import { hitsOverLines, quoteOf, spanOfHit, textHits } from "./match.ts";
import type { AnchorPage, PageRun, PdfSpan } from "./page-run.ts";
import { pageRun, placeOf } from "./page-run.ts";
import { pageQuality } from "./quality.ts";

import { NO_UNICODE } from "#chars.ts";

/** The open file. */
export interface AnchorDocument {
  readonly pageCount: number;
  readonly md5?: string;
  /** Null for a page that cannot be read. */
  readonly page: (pageIndex: number) => Promise<AnchorPage | null>;
}

type PdfResolution = AnchorResolution<PdfSpan>;

/** Make one for each file: it keeps the text of the pages. */
export class PdfAnchorResolver {
  readonly #document: AnchorDocument;
  readonly #pageIndexes: readonly number[];
  readonly #pages = new Map<number, AnchorPage | null>();
  readonly #runs = new Map<string, PageRun>();

  constructor(document: AnchorDocument) {
    this.#document = document;
    this.#pageIndexes = Array.from(
      { length: document.pageCount },
      (_, at) => at,
    );
  }

  async resolve(anchor: DurableAnchor<PdfLocator>): Promise<PdfResolution> {
    const { hint } = anchor;
    const { pageIndex, endPageIndex = pageIndex } = hint;
    const hinted = this.#pageIndexes.slice(pageIndex, endPageIndex + 1);
    await this.#load(hinted);
    const quote = quoteOf(anchor);
    if (quote === null) return this.#unresolvable(hinted);

    const isSameFile =
      hint.md5 !== undefined && hint.md5 === this.#document.md5;
    const isOnHintedPages = (place: PdfSpan) =>
      place[0].pageIndex === pageIndex &&
      place.at(-1)!.pageIndex === endPageIndex;
    const found = (hit: Hit): PdfResolution => {
      const place = spanOfHit(hit, quote);
      return {
        status:
          hit.isVerbatim && isOnHintedPages(place) ? "exact" : "relocated",
        place,
      };
    };

    let near = best(quote, this.#textHits(quote, hinted));
    const isFurnitureKnown = hinted.every(
      (page) => this.#pages.get(page)?.furniture !== undefined,
    );
    const isAsHinted = (hit: Hit) =>
      isWhole(hit) && isOnHintedPages(spanOfHit(hit, quote));
    if (!isFurnitureKnown && !near.some(isAsHinted))
      near = best(quote, [
        ...near,
        ...hitsOverLines(quote, this.#run(hinted, true)),
      ]);
    if (isSameFile && near.some(isWhole)) {
      near = best(quote, [...near, ...(await this.#hitsNearby(quote, hinted))]);
      const hit = hitOfHint(hint, near);
      if (hit !== null && isWhole(hit)) return found(hit);
    }

    await this.#load(this.#pageIndexes);
    let hits = best(quote, [
      ...near,
      ...this.#textHits(quote, this.#pageIndexes),
    ]);
    if (!hits.some(({ agreement, context }) => agreement === context))
      hits = best(quote, [
        ...hits,
        ...fuzzyHits(quote, this.#run(this.#pageIndexes, false)),
      ]);
    const only = isSameFile && hits.length > 1 ? hitOfHint(hint, hits) : null;
    if (only !== null) return found(only);
    const [first, second, ...more] = hits.map((hit) => spanOfHit(hit, quote));
    if (first === undefined) return this.#unresolvable(hinted);
    return second === undefined
      ? found(hits[0]!)
      : { status: "ambiguous", candidates: [first, second, ...more] };
  }

  async #load(pageIndexes: readonly number[]): Promise<void> {
    for (const pageIndex of pageIndexes)
      if (!this.#pages.has(pageIndex))
        this.#pages.set(pageIndex, await this.#document.page(pageIndex));
  }

  #run(pageIndexes: readonly number[], withFurniture: boolean): PageRun {
    const pages = pageIndexes.flatMap((pageIndex) => {
      const page = this.#pages.get(pageIndex);
      return page ? [{ ...page, pageIndex }] : [];
    });
    const hasEachLine =
      withFurniture ||
      pages.every(({ furniture = [] }) => furniture.length === 0);
    const id = `${pageIndexes[0]} ${pageIndexes.length} ${hasEachLine}`;
    const known = this.#runs.get(id);
    if (known !== undefined) return known;
    const run = pageRun(pages, { withFurniture: hasEachLine });
    this.#runs.set(id, run);
    return run;
  }

  #textHits(quote: Quote, pageIndexes: readonly number[]): Hit[] {
    const runs = [this.#run(pageIndexes, true), this.#run(pageIndexes, false)];
    return [...new Set(runs)].flatMap((run) => textHits(quote, run));
  }

  async #hitsNearby(quote: Quote, hinted: readonly number[]): Promise<Hit[]> {
    const first = hinted[0]!;
    const hits: Hit[] = [];
    for (let by = -HINT_REACH; by <= HINT_REACH; by++) {
      const pages = this.#pageIndexes.slice(
        Math.max(0, first + by),
        Math.max(0, first + by + hinted.length),
      );
      if (by === 0 || pages.length === 0) continue;
      await this.#load(pages);
      hits.push(...this.#textHits(quote, pages));
    }
    return hits;
  }

  #unresolvable(hinted: readonly number[]): PdfResolution {
    const reasons = hinted.map((pageIndex): UnresolvableReason => {
      const chars = this.#pages.get(pageIndex)?.chars;
      const quality = pageQuality(
        chars
          ? {
              chars: chars.length,
              noUnicode: chars.filter(({ c }) => NO_UNICODE.test(c)).length,
            }
          : null,
      );
      if (quality === "failed") return "page-failed";
      return quality === "read" ? "text-removed" : quality;
    });
    return {
      status: "unresolvable",
      reason:
        reasons.find((reason) => reason !== "text-removed") ?? "text-removed",
    };
  }
}

const isWhole = ({ agreement, context, isVerbatim }: Hit): boolean =>
  isVerbatim && agreement === context;

/** A text of this many units is evidence without its context. */
const LONG_TEXT = 48;
/** In units of context: of two hits with the same context, the one with the text as it was wins. */
const VARIANT_COST = 0.5;

function best(quote: Quote, hits: readonly Hit[]): Hit[] {
  const [start, end] = quote.exact;
  const rankOf = ({ agreement, edits, isVerbatim }: Hit) =>
    agreement - edits * CONTEXT_PER_EDIT - (isVerbatim ? 0 : VARIANT_COST);
  const accepted = hits.filter(
    ({ agreement, context }) =>
      agreement >= Math.min(CONTEXT_GATE, context) || end - start >= LONG_TEXT,
  );
  const top = accepted.map(rankOf).reduce((a, b) => Math.max(a, b), -Infinity);
  const places = accepted
    .filter((hit) => rankOf(hit) === top)
    .map((hit) => [JSON.stringify(spanOfHit(hit, quote)), hit] as const);
  return [...new Map(places).values()];
}

/** `PdfLocator.at` counts a page with or without its furniture. */
const HEIGHT_TOLERANCE = 0.1;
/** The page of a hint can be wrong by this many pages. */
const HINT_REACH = 3;
/** On 30 PDFs, 0 opens a wrong page for 2 or 3 of 22,000 hints with a wrong page, and 0.005 for none. */
const HEIGHT_MARGIN = 0.01;

/** The hit that a hint into the same file means. Null when another hit is as near, also one on a page beside the hinted one, because the page of the hint is then the only evidence. */
function hitOfHint(
  hint: Pick<PdfLocator, "pageIndex" | "at">,
  hits: readonly Hit[],
): Hit | null {
  const near = hits
    .map((hit) => {
      const place = placeOf(hit.run, hit.parts[0][0]);
      return {
        hit,
        pagesAway: Math.abs(place.pageIndex - hint.pageIndex),
        distance: hint.at === undefined ? 0 : Math.abs(place.at - hint.at),
      };
    })
    .filter(
      ({ pagesAway, distance }) =>
        pagesAway <= HINT_REACH && distance <= HEIGHT_TOLERANCE,
    )
    .toSorted((a, b) => a.distance - b.distance);
  const nearest = near.find(({ pagesAway }) => pagesAway === 0);
  if (nearest === undefined) return null;
  const hasRival = near.some(
    (other) =>
      other !== nearest &&
      other.distance <=
        nearest.distance + (other.pagesAway > 0 ? HEIGHT_MARGIN : 0),
  );
  return hasRival ? null : nearest.hit;
}
