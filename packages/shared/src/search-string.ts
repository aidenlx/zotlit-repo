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

/** One term, or two or more terms that OR joins. A term of a group of two or more is never excluded, and the tokens of a group have one name. */
export type SearchGroup<
  Term extends { readonly excluded: boolean } = SearchTerm,
> = readonly [Term, ...Term[]];

export const isSearchGroup = <Term extends { readonly excluded: boolean }>(
  terms: readonly Term[],
): terms is SearchGroup<Term> => terms.length > 0;

export const mapSearchGroup = <
  Term extends { readonly excluded: boolean },
  To extends { readonly excluded: boolean },
>(
  [first, ...rest]: SearchGroup<Term>,
  to: (term: Term) => To,
): SearchGroup<To> => [to(first), ...rest.map(to)];

/** A part of the search text, with its UTF-16 offsets. */
export interface SearchPart {
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

/** A form that the search does not read (ADR 0138, rule 2). */
export type UnsupportedSearchForm =
  | "word-or-condition"
  | "two-keys"
  | "excluded-in-or"
  | "more-in-parentheses"
  | "nested-parentheses"
  | "excluded-parentheses";

export interface UnsupportedSearchPart extends SearchPart {
  readonly kind: UnsupportedSearchForm;
}

export interface ParsedSearch<Name extends string> {
  /** The groups of words, in the order of the text. */
  readonly terms: readonly SearchGroup[];
  /** The groups of values after a name and a colon, in the order of the text. */
  readonly tokens: readonly SearchGroup<SearchToken<Name>>[];
  /** Each OR with no term on one side, which the search reads as nothing. */
  readonly skipped: readonly SearchPart[];
  /** Each form that the search does not read, in the order of the text. */
  readonly unsupported: readonly UnsupportedSearchPart[];
}

export interface YearSpan {
  readonly from: number | null;
  readonly to: number | null;
}

type Piece =
  | { readonly kind: "space" }
  | {
      readonly kind: "text";
      readonly text: string;
      readonly quoted: boolean;
      readonly from: number;
      readonly to: number;
    };

interface Span {
  readonly from: number;
  readonly to: number;
}

type Item<Name extends string> = Span &
  (
    | { readonly kind: "word"; readonly term: SearchTerm }
    | { readonly kind: "token"; readonly term: SearchToken<Name> }
    | { readonly kind: "or" }
  );

type Atom<Name extends string> = Span &
  (
    | { readonly words: SearchGroup }
    | { readonly tokens: SearchGroup<SearchToken<Name>> }
  );

type Entry<Name extends string> =
  | { readonly kind: "atom"; readonly atom: Atom<Name> }
  | (Span & { readonly kind: "or" });

interface Paren {
  readonly kind: "paren";
  readonly open: boolean;
  readonly at: number;
  /** The offset of the - before an opening parenthesis. */
  readonly minus: number | null;
}

type Mark = { readonly kind: "text" } | { readonly kind: "or" } | Paren;

interface Pair {
  readonly open: number;
  readonly close: number;
  readonly minus: number | null;
  /** An OR is inside the pair or beside it. */
  readonly meant: boolean;
}

const PIECE = /[\s\x85]+|["“”＂][^"“”＂]*["“”＂]?|[^\s\x85"“”＂]+/gu;
const SPACE = /^[\s\x85]/u;
const WORD = /[^\s\x85]/u;
const MINUS = /^[-－]/u;
const LONE_MINUS = /^[-－]$/u;
const QUOTE = /["“”＂]/u;
const CLOSE = /["“”＂]$/u;
const COLON = /[:：]/u;
const CLOSING = regex("^(?<inner>[^(]+?)(?<closing>\\)+)$", "u");
const OR = "OR";
const OPENING = /[(（]/u;
const PARENS = /^[()（）]+$/u;
const OPENS = /^[(（]+/u;
const CLOSES = /[)）]+$/u;
const MINUS_OPEN = /^[-－][(（]/u;
const PUNCTUATION = /^\p{P}+$/u;

function lex(text: string): Piece[] {
  return Array.from(text.matchAll(PIECE), (match): Piece => {
    const [piece] = match;
    if (SPACE.test(piece)) return { kind: "space" };
    const from = match.index;
    const to = from + piece.length;
    if (!QUOTE.test(piece))
      return { kind: "text", text: piece, quoted: false, from, to };
    const body = piece.slice(1);
    const text = CLOSE.test(body) ? body.slice(0, -1) : body;
    return { kind: "text", text, quoted: true, from, to };
  });
}

const atWordStart = (pieces: readonly Piece[], index: number) =>
  (pieces[index - 1]?.kind ?? "space") === "space";

const isOr = (pieces: readonly Piece[], index: number) => {
  const piece = pieces[index];
  return (
    piece?.kind === "text" &&
    !piece.quoted &&
    piece.text === OR &&
    atWordStart(pieces, index) &&
    (pieces[index + 1]?.kind ?? "space") === "space"
  );
};

/** The ORs, the parentheses that can pair, and the other parts of the text, in its order. */
function marksOf(pieces: readonly Piece[]): Mark[] {
  return pieces.flatMap((piece, index): Mark[] => {
    if (piece.kind !== "text") return [];
    if (piece.quoted) return [{ kind: "text" }];
    if (isOr(pieces, index)) return [{ kind: "or" }];
    const minus =
      atWordStart(pieces, index) && MINUS_OPEN.test(piece.text) ? 1 : 0;
    const body = piece.text.slice(minus);
    const paren = (offset: number): Paren => ({
      kind: "paren",
      open: OPENING.test(body[offset]!),
      at: piece.from + minus + offset,
      minus: offset === 0 && minus === 1 ? piece.from : null,
    });
    const offsets = (from: number, count: number) =>
      Array.from({ length: count }, (_, place) => paren(from + place));
    if (PARENS.test(body)) return offsets(0, body.length);
    const opens = OPENS.exec(body)?.[0].length ?? 0;
    const rest = body.slice(opens);
    const closes = OPENING.test(rest)
      ? 0
      : (CLOSES.exec(rest)?.[0].length ?? 0);
    return [
      ...offsets(0, opens),
      { kind: "text" },
      ...offsets(body.length - closes, closes),
    ];
  });
}

/** The pairs of parentheses, in the order of their closing parenthesis. */
function pairsOf(marks: readonly Mark[]): Pair[] {
  const ors: number[] = [];
  let count = 0;
  for (const mark of marks) {
    ors.push(count);
    if (mark.kind === "or") count++;
  }
  const opened: { readonly start: number; readonly paren: Paren }[] = [];
  const pairs: Pair[] = [];
  for (const [index, mark] of marks.entries()) {
    if (mark.kind !== "paren") continue;
    if (mark.open) {
      opened.push({ start: index, paren: mark });
      continue;
    }
    const open = opened.pop();
    if (open === undefined) continue;
    const { start, paren } = open;
    pairs.push({
      open: paren.at,
      close: mark.at,
      minus: paren.minus,
      meant:
        ors[index]! > ors[start]! ||
        marks[start - 1]?.kind === "or" ||
        marks[index + 1]?.kind === "or",
    });
  }
  return pairs;
}

function itemsOf<Name extends string>(
  pieces: readonly Piece[],
  ors: ReadonlySet<number>,
  byName: ReadonlyMap<string, Name>,
): Item<Name>[] {
  const items: Item<Name>[] = [];
  const add = (item: Item<Name>) => {
    if (item.kind === "or" || WORD.test(item.term.text)) items.push(item);
  };
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index];
    if (piece?.kind !== "text") continue;
    const { from, to } = piece;
    const next = pieces[index + 1];
    if (!piece.quoted && ors.has(from)) {
      add({ kind: "or", from, to });
      continue;
    }
    if (!piece.quoted && LONE_MINUS.test(piece.text)) {
      if (next?.kind === "text" && next.quoted) {
        add({
          kind: "word",
          term: { text: next.text, quoted: true, excluded: true },
          from,
          to: next.to,
        });
        index++;
      }
      continue;
    }
    if (piece.quoted || !atWordStart(pieces, index)) {
      add({
        kind: "word",
        term: { text: piece.text, quoted: piece.quoted, excluded: false },
        from,
        to,
      });
      continue;
    }
    const excluded = MINUS.test(piece.text);
    const word = excluded ? piece.text.slice(1) : piece.text;
    const colon = word.search(COLON);
    const name =
      colon === -1 ? undefined : byName.get(word.slice(0, colon).toLowerCase());
    const value = word.slice(colon + 1);
    if (name !== undefined && WORD.test(value) && !PUNCTUATION.test(value)) {
      const { inner = value, closing } = CLOSING.exec(value)?.groups ?? {};
      const end = to - (closing?.length ?? 0);
      add({
        kind: "token",
        term: { name, text: inner, quoted: false, excluded },
        from,
        to: end,
      });
      if (closing !== undefined)
        add({
          kind: "word",
          term: { text: closing, quoted: false, excluded: false },
          from: end,
          to,
        });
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
        add({
          kind: "token",
          term: { name, text: next.text, quoted: true, excluded },
          from,
          to: next.to,
        });
        continue;
      }
    }
    add({
      kind: "word",
      term: { text: word, quoted: false, excluded },
      from,
      to,
    });
  }
  return items;
}

function formOf<Name extends string>(
  left: Atom<Name>,
  right: Atom<Name>,
): UnsupportedSearchForm | null {
  if ("words" in left !== "words" in right) return "word-or-condition";
  if (
    "tokens" in left &&
    "tokens" in right &&
    left.tokens[0].name !== right.tokens[0].name
  )
    return "two-keys";
  const terms = [
    ...("words" in left ? left.words : left.tokens),
    ...("words" in right ? right.words : right.tokens),
  ];
  return terms.some((term) => term.excluded) ? "excluded-in-or" : null;
}

function joined<Name extends string>(
  left: Atom<Name>,
  right: Atom<Name>,
): Atom<Name> {
  const span = { from: left.from, to: right.to };
  if ("words" in left && "words" in right)
    return { ...span, words: [...left.words, ...right.words] };
  if ("tokens" in left && "tokens" in right)
    return { ...span, tokens: [...left.tokens, ...right.tokens] };
  return left;
}

export function parseSearch<const Name extends string>(
  text: string,
  names: readonly Name[],
): ParsedSearch<Name> {
  const byName = new Map(names.map((name) => [name.toLowerCase(), name]));
  const part = ({ from, to }: Span): SearchPart => ({
    text: text.slice(from, to),
    from,
    to,
  });
  const skipped: SearchPart[] = [];
  const unsupported: UnsupportedSearchPart[] = [];
  const unread = (kind: UnsupportedSearchForm, span: Span) =>
    unsupported.push({ kind, ...part(span) });

  const pieces = lex(text);
  const ors = new Set(
    pieces.flatMap((piece, index) =>
      piece.kind === "text" && isOr(pieces, index) ? [piece.from] : [],
    ),
  );
  const pairs = pairsOf(marksOf(pieces));
  const meant = pairs.filter((pair) => pair.meant);
  for (const pair of pairs)
    if (pair.minus !== null)
      unread("excluded-parentheses", { from: pair.minus, to: pair.close + 1 });
  for (const pair of meant)
    if (
      meant.some((inner) => inner.open > pair.open && inner.close < pair.close)
    )
      unread("nested-parentheses", { from: pair.open, to: pair.close + 1 });

  const read = meant.reduce(
    (masked, { open, close }) =>
      `${masked.slice(0, open)} ${masked.slice(open + 1, close)} ${masked.slice(close + 1)}`,
    text,
  );
  const items = itemsOf(lex(read), ors, byName);
  const bounds = [
    ...meant.map(({ open }) => ({ kind: "open" as const, at: open })),
    ...meant.map(({ close }) => ({ kind: "close" as const, at: close })),
  ];
  const sequence = [
    ...items.map((item) => ({ at: item.from, item })),
    ...bounds.map((bound) => ({ at: bound.at, bound })),
  ].toSorted((a, b) => a.at - b.at);

  const join = (entries: readonly Entry<Name>[]): Atom<Name>[] => {
    const groups: Atom<Name>[] = [];
    let joining = false;
    for (const [index, entry] of entries.entries()) {
      if (entry.kind === "or") {
        const right = entries[index + 1];
        if (entries[index - 1]?.kind !== "atom" || right?.kind !== "atom") {
          skipped.push(part(entry));
          continue;
        }
        const left = groups.at(-1)!;
        const form = formOf(left, right.atom);
        if (form === null) joining = true;
        else unread(form, { from: left.from, to: right.atom.to });
        continue;
      }
      groups.push(joining ? joined(groups.pop()!, entry.atom) : entry.atom);
      joining = false;
    }
    return groups;
  };

  let place = 0;
  const entriesUntilClose = (): Entry<Name>[] => {
    const entries: Entry<Name>[] = [];
    while (place < sequence.length) {
      const next = sequence[place++]!;
      if ("item" in next) {
        const { item } = next;
        const { from, to } = item;
        entries.push(
          item.kind === "or"
            ? item
            : {
                kind: "atom",
                atom:
                  item.kind === "word"
                    ? { from, to, words: [item.term] }
                    : { from, to, tokens: [item.term] },
              },
        );
        continue;
      }
      if (next.bound.kind === "close") return entries;
      const inner = join(entriesUntilClose());
      const span = { from: next.at, to: sequence[place - 1]!.at + 1 };
      if (inner.length > 1) unread("more-in-parentheses", span);
      const atoms = inner.length === 1 ? [{ ...inner[0]!, ...span }] : inner;
      entries.push(...atoms.map((atom) => ({ kind: "atom" as const, atom })));
    }
    return entries;
  };
  const groups = join(entriesUntilClose());
  return {
    terms: groups.flatMap((group) => ("words" in group ? [group.words] : [])),
    tokens: groups.flatMap((group) =>
      "tokens" in group ? [group.tokens] : [],
    ),
    skipped,
    unsupported: unsupported.toSorted((a, b) => a.from - b.from),
  };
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
