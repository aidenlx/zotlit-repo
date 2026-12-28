import type { PageRange } from "#text-selection.ts";

import type {
  AnchorResolution,
  DurableAnchor,
  PageQualityStatus,
  PdfLocator,
  UnresolvableReason,
} from "@zotlit/shared/anchor";
import { AT_DECIMALS } from "@zotlit/shared/anchor-link";
import { pageQuality } from "@zotlit/shared/page-quality";

import { CONTEXT_GATE, CONTEXT_PER_EDIT, fuzzyHits } from "./fuzzy.ts";
import type { Hit, Quote } from "./match.ts";
import { hitsOverLines, quoteOf, spanOfHit, textHits } from "./match.ts";
import type { AnchorPage, PageRun, PageText, PdfSpan } from "./page-run.ts";
import { pageRun, pageText, placeOf } from "./page-run.ts";
import { anchorOfRanges } from "./quote.ts";

import { isLostText } from "#chars.ts";

/** The open file. */
export interface AnchorDocument {
  readonly pageCount: number;
  /** Null for a page that cannot be read. */
  readonly page: (pageIndex: number) => Promise<AnchorPage | null>;
  /** The MD5 of the file, or null when it is not known yet. */
  readonly md5: string | null;
  /** Null when it cannot be known. The resolver does not call it again once it has the value. */
  readonly readMd5: () => Promise<string | null>;
}

type PdfResolution = AnchorResolution<PdfSpan>;

/** Each call writes the MD5 of the file if it is known by then. */
export type WrittenAnchor = () => DurableAnchor<PdfLocator>;

interface ReadPage {
  readonly text: PageText;
  /** `text` without the furniture: the same object when the page has none. */
  readonly body: PageText;
  readonly isFurnitureKnown: boolean;
  readonly quality: PageQualityStatus;
}

/**
 * Make one for each file: it keeps the text of the pages and the MD5.
 *
 * A link with an MD5 is into this file only when the MD5 of the file is known
 * and agrees. In any other file the page and the height of the link do not
 * choose between two copies of the text, so the resolver reads all pages,
 * which on a phone can download the whole PDF.
 */
export class PdfAnchorResolver {
  readonly #document: AnchorDocument;
  readonly #pageIndexes: readonly number[];
  readonly #pages = new Map<number, ReadPage | null>();
  readonly #runs = new Map<string, PageRun>();
  #md5: string | null;
  #md5Read: Promise<string | null> | null = null;

  constructor(document: AnchorDocument) {
    this.#document = document;
    this.#md5 = document.md5;
    this.#pageIndexes = Array.from(
      { length: document.pageCount },
      (_, at) => at,
    );
  }

  /** Null when the ranges have no text to find. */
  anchorOf(ranges: readonly PageRange[]): WrittenAnchor | null {
    return (
      anchorOfRanges(ranges, null) && (() => anchorOfRanges(ranges, this.#md5)!)
    );
  }

  async resolve(
    anchor: DurableAnchor<PdfLocator>,
    { signal }: { readonly signal?: AbortSignal } = {},
  ): Promise<PdfResolution> {
    const { hint } = anchor;
    const { pageIndex, endPageIndex = pageIndex } = hint;
    const hinted = this.#pageIndexes.slice(pageIndex, endPageIndex + 1);
    const intoThisFile = this.#isIntoThisFile(hint);
    await this.#load(hinted, signal);
    const quote = quoteOf(anchor);
    if (quote === null) return this.#unresolvable(hinted);

    const isSameFile = await intoThisFile;
    const coversHintedPages = (place: PdfSpan) =>
      place[0].pageIndex === pageIndex &&
      place.at(-1)!.pageIndex === endPageIndex;
    // The link of a paragraph over a page end quotes only its first words.
    const isWithinHintedPages = (place: PdfSpan) =>
      place[0].pageIndex === pageIndex &&
      place.at(-1)!.pageIndex <= endPageIndex;
    // In another file, the lines between two parts can be other text that repeats one part. Then only the height tells.
    const isAsLinked = (hit: Hit) =>
      isSameFile ||
      (isWhole(hit) &&
        (hit.parts.length === 1 ||
          distanceFrom(hint, hit).height <= HEIGHT_TOLERANCE));
    const found = (hit: Hit): PdfResolution => {
      const place = spanOfHit(hit, quote);
      const { isVerbatim } = hit;
      return isVerbatim && isWithinHintedPages(place) && isAsLinked(hit)
        ? { status: "exact", place }
        : { status: "relocated", place, isVerbatim };
    };

    let near = best(quote, this.#textHits(quote, hinted));
    const isFurnitureKnown = hinted.every(
      (page) => this.#pages.get(page)?.isFurnitureKnown === true,
    );
    const isAsHinted = (hit: Hit) =>
      isWhole(hit) && coversHintedPages(spanOfHit(hit, quote));
    if (!isFurnitureKnown && !near.some(isAsHinted)) {
      const startOf = (hit: Hit) => {
        const [{ pageIndex, start }] = spanOfHit(hit, quote);
        return `${pageIndex} ${start}`;
      };
      const together = new Set(near.filter(isWhole).map(startOf));
      near = best(quote, [
        ...near,
        ...hitsOverLines(quote, this.#run(hinted, true)).filter(
          (hit) => !together.has(startOf(hit)),
        ),
      ]);
    }
    if (isSameFile && near.some(isWhole)) {
      near = best(quote, [
        ...near,
        ...(await this.#hitsNearby(quote, hinted, signal)),
      ]);
      const hit = hitOfHint(hint, near);
      if (hit !== null && isWhole(hit)) return found(hit);
    }

    await this.#load(this.#pageIndexes, signal);
    let hits = best(quote, [
      ...near,
      ...this.#textHits(quote, this.#pageIndexes),
    ]);
    if (!hits.some(({ agreement, context }) => agreement === context))
      hits = best(quote, [
        ...hits,
        ...(endPageIndex > pageIndex ? this.#hitsOverPageEnds(quote) : []),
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

  async #isIntoThisFile({ md5 }: PdfLocator): Promise<boolean> {
    if (md5 === undefined) return true;
    return (await this.readMd5())?.startsWith(md5) === true;
  }

  readMd5(): Promise<string | null> {
    if (this.#md5 !== null) return Promise.resolve(this.#md5);
    return (this.#md5Read ??= this.#document.readMd5().then((md5) => {
      this.#md5 = md5;
      this.#md5Read = null;
      return md5;
    }));
  }

  async #load(
    pageIndexes: readonly number[],
    signal: AbortSignal | undefined,
  ): Promise<void> {
    for (const pageIndex of pageIndexes) {
      if (this.#pages.has(pageIndex)) continue;
      signal?.throwIfAborted();
      const page = await this.#document.page(pageIndex);
      this.#pages.set(pageIndex, page && readPage(page));
    }
  }

  #run(pageIndexes: readonly number[], withFurniture: boolean): PageRun {
    const pages = pageIndexes.flatMap((pageIndex) => {
      const page = this.#pages.get(pageIndex);
      return page ? [{ ...page, pageIndex }] : [];
    });
    const hasEachLine =
      withFurniture || pages.every(({ text, body }) => text === body);
    const id = `${pageIndexes[0]} ${pageIndexes.length} ${hasEachLine}`;
    const known = this.#runs.get(id);
    if (known !== undefined) return known;
    const run = pageRun(
      pages.map(({ pageIndex, text, body }) => ({
        pageIndex,
        text: hasEachLine ? text : body,
      })),
    );
    this.#runs.set(id, run);
    return run;
  }

  #textHits(quote: Quote, pageIndexes: readonly number[]): Hit[] {
    const runs = [this.#run(pageIndexes, true), this.#run(pageIndexes, false)];
    return [...new Set(runs)].flatMap((run) => textHits(quote, run));
  }

  #hitsOverPageEnds(quote: Quote): Hit[] {
    return this.#pageIndexes
      .slice(1)
      .flatMap((next) =>
        hitsOverLines(quote, this.#run([next - 1, next], false)),
      );
  }

  async #hitsNearby(
    quote: Quote,
    hinted: readonly number[],
    signal: AbortSignal | undefined,
  ): Promise<Hit[]> {
    const first = hinted[0]!;
    await Promise.all(
      this.#pageIndexes
        .slice(
          Math.max(0, first - HINT_REACH),
          first + hinted.length + HINT_REACH,
        )
        .map((pageIndex) => this.#load([pageIndex], signal)),
    );
    const hits: Hit[] = [];
    for (let by = -HINT_REACH; by <= HINT_REACH; by++) {
      const pages = this.#pageIndexes.slice(
        Math.max(0, first + by),
        Math.max(0, first + by + hinted.length),
      );
      if (by === 0 || pages.length === 0) continue;
      hits.push(...this.#textHits(quote, pages));
    }
    return hits;
  }

  #unresolvable(hinted: readonly number[]): PdfResolution {
    const reasons = hinted.map((pageIndex): UnresolvableReason => {
      const quality = this.#pages.get(pageIndex)?.quality ?? "failed";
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

function readPage({ chars, furniture }: AnchorPage): ReadPage {
  const text = pageText(chars, []);
  return {
    text,
    body:
      furniture === undefined || furniture.length === 0
        ? text
        : pageText(chars, furniture),
    isFurnitureKnown: furniture !== undefined,
    quality: pageQuality({
      chars: chars.length,
      noUnicode: chars.filter(isLostText).length,
    }),
  };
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
const HEIGHT_MARGIN = 0.5 * 10 ** -AT_DECIMALS;

function distanceFrom(
  { pageIndex, at }: Pick<PdfLocator, "pageIndex" | "at">,
  hit: Hit,
): { readonly pages: number; readonly height: number } {
  const place = placeOf(hit.run, hit.parts[0][0]);
  return {
    pages: Math.abs(place.pageIndex - pageIndex),
    height: at === undefined ? 0 : Math.abs(place.at - at),
  };
}

/** The hit that a hint into the same file means. Null when another hit is as near, also one on a page beside the hinted one, because the page of the hint is then the only evidence. */
function hitOfHint(
  hint: Pick<PdfLocator, "pageIndex" | "at">,
  hits: readonly Hit[],
): Hit | null {
  const places = hits.map((hit) => ({ hit, ...distanceFrom(hint, hit) }));
  const near = places
    .filter(
      ({ pages, height }) => pages <= HINT_REACH && height <= HEIGHT_TOLERANCE,
    )
    .toSorted((a, b) => a.height - b.height);
  const nearest = near.find(({ pages }) => pages === 0);
  if (nearest === undefined) return null;
  const hasRival = near.some(
    (other) =>
      other !== nearest && other.height <= nearest.height + HEIGHT_MARGIN,
  );
  const isChosenByHeightAlone =
    nearest.hit.context < CONTEXT_GATE &&
    places.some((other) => other !== nearest && other.pages === 0);
  return hasRival || isChosenByHeightAlone ? null : nearest.hit;
}
