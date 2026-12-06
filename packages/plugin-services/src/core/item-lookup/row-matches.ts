import type { Ranges, Segment } from "@zotlit/plugin-kernel/match-snippet.ts";
import {
  matchSnippet,
  mergeRanges,
} from "@zotlit/plugin-kernel/match-snippet.ts";
import type {
  FieldMatch,
  MatchedField,
} from "@zotlit/zotero-reads/contract/rpc.ts";

function occurrences(text: string, part: string): [number, number][] {
  const found: [number, number][] = [];
  if (part.length === 0) return found;
  for (
    let at = text.indexOf(part);
    at !== -1;
    at = text.indexOf(part, at + part.length)
  )
    found.push([at, at + part.length]);
  return found;
}

export interface ShownRow {
  readonly title: string;
  readonly authorYear: string;
  readonly publication: string;
  readonly citationKey: string | null;
}

export interface RowMatches {
  readonly title: Segment[];
  readonly authorYear: Segment[];
  readonly publication: Segment[];
  readonly citationKey: Segment[];
  readonly unshown: {
    readonly field: MatchedField;
    readonly snippet: Segment[];
  } | null;
}

const SHOWN = ["title", "authorYear", "publication", "citationKey"] as const;

const PLACE_OF = {
  shortTitle: "title",
  creators: "authorYear",
  year: "authorYear",
  venue: "publication",
  citationKey: "citationKey",
} as const satisfies Record<MatchedField, (typeof SHOWN)[number]>;

export function rowMatches(
  row: ShownRow,
  hit: {
    readonly matches: Ranges;
    readonly fieldMatches: readonly FieldMatch[];
  },
  titleBudget: number,
): RowMatches {
  const found: Record<(typeof SHOWN)[number], [number, number][]> = {
    title: hit.matches.map(([start, end]): [number, number] => [start, end]),
    authorYear: [],
    publication: [],
    citationKey: [],
  };
  let hidden: FieldMatch | null = null;
  for (const match of hit.fieldMatches) {
    let missing = false;
    const place = PLACE_OF[match.field];
    for (const [from, to] of match.ranges) {
      const at = occurrences(row[place] ?? "", match.text.slice(from, to));
      if (at.length === 0) missing = true;
      found[place].push(...at);
    }
    if (missing) hidden ??= match;
  }
  const marked = SHOWN.some((place) => found[place].length > 0);
  const snippet = (place: (typeof SHOWN)[number]): Segment[] => {
    const text = row[place] ?? "";
    if (place !== "title" && found[place].length === 0)
      return text ? [{ text, marked: false }] : [];
    return matchSnippet(text, mergeRanges(found[place]), titleBudget);
  };
  return {
    title: snippet("title"),
    authorYear: snippet("authorYear"),
    publication: snippet("publication"),
    citationKey: snippet("citationKey"),
    unshown:
      hidden === null || marked
        ? null
        : {
            field: hidden.field,
            snippet: matchSnippet(hidden.text, hidden.ranges, titleBudget),
          },
  };
}
