/** The parser of the search string at b49fc7512, before OR and parentheses: the oracle of the text that has no OR. */
import { regex } from "@zotlit/config/regex";

export const SEARCH_KEYS = [
  "tag",
  "author",
  "year",
  "type",
  "collection",
  "color",
] as const;

export type SearchKey = (typeof SEARCH_KEYS)[number];

export interface SearchTerm {
  readonly text: string;
  readonly quoted: boolean;
  readonly excluded: boolean;
}

export interface SearchToken<Name extends string> extends SearchTerm {
  readonly name: Name;
}

export interface ParsedSearch<Name extends string> {
  readonly terms: readonly SearchTerm[];
  /** The values after a name and a colon, in the order of the text. */
  readonly tokens: readonly SearchToken<Name>[];
}

export interface YearSpan {
  readonly from: number | null;
  readonly to: number | null;
}

type Piece =
  | { readonly kind: "space" }
  | { readonly kind: "text"; readonly text: string; readonly quoted: boolean };

const PIECE = /[\s\x85]+|["“”＂][^"“”＂]*["“”＂]?|[^\s\x85"“”＂]+/gu;
const SPACE = /^[\s\x85]/u;
const WORD = /[^\s\x85]/u;
const MINUS = /^[-－]/u;
const LONE_MINUS = /^[-－]$/u;
const QUOTE = /["“”＂]/u;
const CLOSE = /["“”＂]$/u;
const COLON = /[:：]/u;
const CLOSING = regex("^(?<inner>[^(]+?)(?<closing>\\)+)$", "u");

function lex(text: string): Piece[] {
  return Array.from(text.matchAll(PIECE), ([piece]): Piece => {
    if (SPACE.test(piece)) return { kind: "space" };
    if (!QUOTE.test(piece)) return { kind: "text", text: piece, quoted: false };
    const body = piece.slice(1);
    const text = CLOSE.test(body) ? body.slice(0, -1) : body;
    return { kind: "text", text, quoted: true };
  });
}

function add<Term extends SearchTerm>(list: Term[], term: Term): void {
  if (WORD.test(term.text)) list.push(term);
}

export function parseSearch<const Name extends string>(
  text: string,
  names: readonly Name[],
): ParsedSearch<Name> {
  const byName = new Map(names.map((name) => [name.toLowerCase(), name]));
  const terms: SearchTerm[] = [];
  const tokens: SearchToken<Name>[] = [];
  const pieces = lex(text);
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index];
    if (piece?.kind !== "text") continue;
    const next = pieces[index + 1];
    if (!piece.quoted && LONE_MINUS.test(piece.text)) {
      if (next?.kind === "text" && next.quoted) {
        add(terms, { text: next.text, quoted: true, excluded: true });
        index++;
      }
      continue;
    }
    if (piece.quoted || (pieces[index - 1]?.kind ?? "space") !== "space") {
      add(terms, {
        text: piece.text,
        quoted: piece.quoted,
        excluded: false,
      });
      continue;
    }
    const excluded = MINUS.test(piece.text);
    const word = excluded ? piece.text.slice(1) : piece.text;
    const colon = word.search(COLON);
    const name =
      colon === -1 ? undefined : byName.get(word.slice(0, colon).toLowerCase());
    const value = word.slice(colon + 1);
    if (name !== undefined && WORD.test(value)) {
      const { inner = value, closing } = CLOSING.exec(value)?.groups ?? {};
      tokens.push({ name, text: inner, quoted: false, excluded });
      if (closing !== undefined)
        terms.push({ text: closing, quoted: false, excluded: false });
      continue;
    }
    if (
      name !== undefined &&
      value === "" &&
      next?.kind === "text" &&
      next.quoted
    ) {
      index++;
      if (WORD.test(next.text)) {
        tokens.push({ name, text: next.text, quoted: true, excluded });
        continue;
      }
    }
    add(terms, { text: word, quoted: false, excluded });
  }
  return { terms, tokens };
}

const YEAR_SPAN = regex(
  "^(?:(?<year>\\d{1,4})|(?<from>\\d{1,4})?\\.\\.(?<to>\\d{1,4})?)$",
  "u",
);

/** A year (2019) or a span of years (2015..2019, 2015.., ..1990), with its ends in order; null for other text. */
export function parseYearSpan(text: string): YearSpan | null {
  const { year, from, to } = YEAR_SPAN.exec(text)?.groups ?? {};
  if (year !== undefined) return { from: Number(year), to: Number(year) };
  if (from === undefined && to === undefined) return null;
  const low = from === undefined ? null : Number(from);
  const high = to === undefined ? null : Number(to);
  return low !== null && high !== null && low > high
    ? { from: high, to: low }
    : { from: low, to: high };
}