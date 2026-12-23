import type { CitableItem } from "#queries/citable-items.ts";

import type { Hit } from "./cited-work.ts";
import { arxivOf, doiOf, lettersOf } from "./cited-work.ts";
import type { TitledWorks } from "./titled-reference.ts";
import {
  addTitledWork,
  arxivHits,
  doiHits,
  titleHits,
} from "./titled-reference.ts";
import type { UntitledWorks } from "./untitled-reference.ts";
import { addUntitledWork, untitledHits } from "./untitled-reference.ts";

/** The version of the rules that find a citation. A PDF of another version is matched again. */
export const MATCHER_VERSION = 1;

interface Identity {
  readonly itemID: number;
  /** The DOI, the arXiv number and the letters of the title that the item has. */
  readonly names: readonly string[];
}

export class CitationDictionary {
  readonly titled: TitledWorks = {
    byTitleStart: new Map(),
    byArxiv: new Map(),
    byDoiStart: new Map(),
  };
  readonly untitled: UntitledWorks = new Map();
  readonly identities: Identity[] = [];

  add(item: CitableItem): void {
    addTitledWork(this.titled, item);
    addUntitledWork(this.untitled, item);
    const title = lettersOf(item.fields.title ?? "");
    this.identities.push({
      itemID: item.itemID,
      names: [doiOf(item), arxivOf(item), title].filter((name) => name !== ""),
    });
  }
}

/** The items that a PDF belongs to, and each other item of the same paper. */
function samePaper(
  { identities }: CitationDictionary,
  paperIDs: readonly number[],
): ReadonlySet<number> {
  const isOwn = ({ itemID }: Identity) => paperIDs.includes(itemID);
  const ownNames = new Set(
    identities.filter(isOwn).flatMap(({ names }) => names),
  );
  return new Set(
    identities
      .filter(
        (identity) =>
          isOwn(identity) || identity.names.some((name) => ownNames.has(name)),
      )
      .map(({ itemID }) => itemID),
  );
}

export interface Citation {
  readonly citedItemID: number;
  readonly via: "title" | "doi" | "arxiv" | "untitled";
  readonly pageIndex: number;
  /** Offsets in the body of the page. A citation that goes over the page end has its end past the body, as if the next body followed after a line break. */
  readonly start: number;
  readonly end: number;
}

function joinPages(bodies: readonly string[]) {
  const starts: number[] = [];
  let length = 0;
  const pages = bodies.map((body) => {
    const page = body.endsWith("\n") ? body : `${body}\n`;
    starts.push(length);
    length += page.length;
    return page;
  });
  return { text: pages.join(""), starts };
}

/**
 * Gives one citation for each cited item: its first place, by title when the
 * text prints the title. Yields after each stretch of text, and the stretches
 * do not change the result.
 */
export function* citationsIn(
  dictionary: CitationDictionary,
  bodies: readonly string[],
  paperIDs: readonly number[],
): Generator<void, Citation[]> {
  const { text, starts } = joinPages(bodies);
  const own = samePaper(dictionary, paperIDs);
  const found = new Map<number, Citation>();
  const addAs =
    (via: Citation["via"]) =>
    ({ itemID, start, end }: Hit) => {
      if (own.has(itemID) || found.has(itemID)) return;
      const pageIndex = starts.findLastIndex((first) => first <= start);
      const first = starts[pageIndex]!;
      found.set(itemID, {
        citedItemID: itemID,
        via,
        pageIndex,
        start: start - first,
        end: end - first,
      });
    };
  yield* titleHits(dictionary.titled, text, addAs("title"));
  yield;
  yield* doiHits(dictionary.titled, text, addAs("doi"));
  yield;
  yield* arxivHits(dictionary.titled, text, addAs("arxiv"));
  yield;
  yield* untitledHits(dictionary.untitled, text, addAs("untitled"));
  return [...found.values()];
}
