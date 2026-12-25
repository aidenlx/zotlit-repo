import { regex } from "@zotlit/config/regex";

export const SEARCH_KEYS = [
  "tag",
  "author",
  "year",
  "type",
  "collection",
  "color",
  "cites",
  "citedby",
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

export interface SearchPart {
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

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
  readonly terms: readonly SearchGroup[];
  readonly tokens: readonly SearchGroup<SearchToken<Name>>[];
  readonly loneOrs: readonly SearchPart[];
  readonly unsupported: readonly UnsupportedSearchPart[];
}

export type SearchMarkKind =
  | "word"
  | "phrase"
  | "excluded"
  | "key"
  | "value"
  | "or"
  | "skipped-or"
  | "parenthesis"
  | "unsupported";

interface Span {
  readonly from: number;
  readonly to: number;
}

/** A key with no value that the search can read, such as `tag:`, `tag:"` or `year:..`. The search reads its text as a word. */
export interface OpenKey {
  readonly excluded: boolean;
  /** The key with its colon. */
  readonly key: Span;
  /** What follows the colon: nothing, an empty or open quote, or punctuation. */
  readonly value: Span;
}

/** A part of the search text and how the search reads it. Marks do not overlap, except an excluded mark, which holds the key and the value of its condition, and an unsupported part, which can overlap any mark. */
export interface SearchMark extends Span {
  readonly kind: SearchMarkKind;
  /** Only on the word or excluded mark of a key with no value yet. */
  readonly openKey?: OpenKey;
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

type Item<Name extends string> = Span &
  (
    | {
        readonly kind: "word";
        readonly term: SearchTerm;
        readonly openKey?: OpenKey | undefined;
      }
    | { readonly kind: "token"; readonly term: SearchToken<Name> }
    | { readonly kind: "or" }
  );

type Atom<Name extends string> = Span &
  (
    | { readonly words: SearchGroup }
    | { readonly tokens: SearchGroup<SearchToken<Name>> }
  );

type Operand<Name extends string> =
  | Atom<Name>
  | (Span & { readonly failed: readonly Atom<Name>[] });

type Entry<Name extends string> =
  | { readonly kind: "atom"; readonly atom: Operand<Name> }
  | (Span & { readonly kind: "or" });

interface Places {
  readonly ors: ReadonlySet<number>;
  readonly unpaired: ReadonlySet<number>;
}

interface Key<Name extends string> {
  readonly excluded: boolean;
  readonly word: string;
  readonly name: Name | undefined;
  readonly value: string;
}

interface Paren {
  readonly kind: "paren";
  readonly open: boolean;
  readonly at: number;
  readonly minusAt: number | null;
}

type Mark = { readonly kind: "text" } | { readonly kind: "or" } | Paren;

interface Pair {
  readonly open: number;
  readonly close: number;
  readonly minusAt: number | null;
  readonly nearOr: boolean;
}

const PIECE = /[\s\x85]+|["“”＂][^"“”＂]*["“”＂]?|[^\s\x85"“”＂]+/gu;
const SPACE = /^[\s\x85]/u;
const WORD = /[^\s\x85]/u;
const MINUS = /^[-－]/u;
const LONE_MINUS = /^[-－]$/u;
const QUOTE = /["“”＂]/u;
const CLOSE = /["“”＂]$/u;
const COLON = /[:：]/u;
const CLOSING = regex("^(?<inner>[^(（]*?)(?<closing>[)）]+)$", "u");
const OR = "OR";
const OPENING = /[(（]/u;
const PARENS = /^[()（）]+$/u;
const OPENS = /^[(（]+/u;
const CLOSES = /[)）]+$/u;
const CLOSER = /[)）]/u;
const MINUS_OPEN = /^[-－][(（]/u;
const PUNCTUATION = /^\p{P}+$/u;

/** The name that the text of a key gives: in any letter case, also in the full-width letters of a Chinese or Japanese input method. */
export const searchKeyName = (written: string): string =>
  written.normalize("NFKC").toLowerCase();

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

function unclosed(text: string): number {
  let depth = 0;
  for (const char of text)
    if (OPENING.test(char)) depth++;
    else if (CLOSER.test(char) && depth > 0) depth--;
  return depth;
}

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
      minusAt: offset === 0 && minus === 1 ? piece.from : null,
    });
    const offsets = (from: number, count: number) =>
      Array.from({ length: count }, (_, place) => paren(from + place));
    if (PARENS.test(body)) return offsets(0, body.length);
    const opens = OPENS.exec(body)?.[0].length ?? 0;
    const rest = body.slice(opens);
    const trailing = CLOSES.exec(rest)?.[0].length ?? 0;
    const closes = Math.max(
      0,
      trailing - unclosed(rest.slice(0, rest.length - trailing)),
    );
    return [
      ...offsets(0, opens),
      { kind: "text" },
      ...offsets(body.length - closes, closes),
    ];
  });
}

function pairsOf(marks: readonly Mark[]): {
  readonly pairs: readonly Pair[];
  readonly unpaired: ReadonlySet<number>;
  readonly openGroup: boolean;
} {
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
      minusAt: paren.minusAt,
      nearOr:
        ors[index]! > ors[start]! ||
        marks[start - 1]?.kind === "or" ||
        marks[index + 1]?.kind === "or",
    });
  }
  return {
    pairs,
    unpaired: new Set(opened.map(({ paren }) => paren.at)),
    openGroup: opened.some(({ start }) => ors[start]! < count),
  };
}

/** True when a parenthesis before an OR has no closing one. The search reads it as punctuation. */
export const hasOpenGroup = (text: string): boolean =>
  pairsOf(marksOf(lex(text))).openGroup;

function keyOf<Name extends string>(
  text: string,
  byName: ReadonlyMap<string, Name>,
): Key<Name> {
  const excluded = MINUS.test(text);
  const word = excluded ? text.slice(1) : text;
  const colon = word.search(COLON);
  const name =
    colon === -1 ? undefined : byName.get(searchKeyName(word.slice(0, colon)));
  return { excluded, word, name, value: word.slice(colon + 1) };
}

function openKeyOf<Name extends string>(
  { excluded, name, value }: Key<Name>,
  { from, to }: Span,
): OpenKey | undefined {
  if (name === undefined) return undefined;
  const { inner = value } = CLOSING.exec(value)?.groups ?? {};
  const start = to - value.length;
  return {
    excluded,
    key: { from: from + (excluded ? 1 : 0), to: start },
    value: { from: start, to: start + inner.length },
  };
}

function conditionOf<Name extends string>(
  key: Key<Name>,
  span: Span,
  next: Piece | undefined,
): { readonly items: Item<Name>[]; readonly quoted: boolean } | null {
  const { excluded, word, name, value } = key;
  const { from, to } = span;
  if (name === undefined) return null;
  if (WORD.test(value) && !PUNCTUATION.test(value)) {
    const { inner = value, closing } = CLOSING.exec(value)?.groups ?? {};
    const end = to - (closing?.length ?? 0);
    const token: Item<Name> = {
      kind: "token",
      term: { name, text: inner, quoted: false, excluded },
      from,
      to: end,
    };
    if (closing === undefined) return { items: [token], quoted: false };
    const word: Item<Name> = {
      kind: "word",
      term: { text: closing, quoted: false, excluded: false },
      from: end,
      to,
    };
    return { items: [token, word], quoted: false };
  }
  if (value !== "" || next?.kind !== "text" || !next.quoted) return null;
  if (!WORD.test(next.text)) {
    const term = { text: word, quoted: false, excluded };
    const openKey = {
      ...openKeyOf(key, span)!,
      value: { from: next.from, to: next.to },
    };
    return {
      items: [{ kind: "word", term, openKey, from, to: next.to }],
      quoted: true,
    };
  }
  const token: Item<Name> = {
    kind: "token",
    term: { name, text: next.text, quoted: true, excluded },
    from,
    to: next.to,
  };
  return { items: [token], quoted: true };
}

function itemsOf<Name extends string>(
  pieces: readonly Piece[],
  { ors, unpaired }: Places,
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
    const opens = OPENS.exec(piece.text)?.[0].length ?? 0;
    const start = opens > 0 && unpaired.has(from + opens - 1) ? opens : 0;
    const span = { from: from + start, to };
    const key = keyOf(piece.text.slice(start), byName);
    const condition = conditionOf(key, span, next);
    if (condition === null) {
      const { word, excluded } =
        start > 0 ? { word: piece.text, excluded: false } : key;
      add({
        kind: "word",
        term: { text: word, quoted: false, excluded },
        openKey: openKeyOf(key, span),
        from,
        to,
      });
      continue;
    }
    if (start > 0)
      add({
        kind: "word",
        term: {
          text: piece.text.slice(0, start),
          quoted: false,
          excluded: false,
        },
        from,
        to: span.from,
      });
    condition.items.forEach(add);
    if (condition.quoted) index++;
  }
  return items;
}

const hasExcluded = (terms: readonly { readonly excluded: boolean }[]) =>
  terms.some((term) => term.excluded);

function orOf<Name extends string>(
  left: Atom<Name>,
  right: Atom<Name>,
): Atom<Name> | UnsupportedSearchForm {
  const span = { from: left.from, to: right.to };
  if ("words" in left && "words" in right) {
    const words: SearchGroup = [...left.words, ...right.words];
    return hasExcluded(words) ? "excluded-in-or" : { ...span, words };
  }
  if ("tokens" in left && "tokens" in right) {
    if (left.tokens[0].name !== right.tokens[0].name) return "two-keys";
    const tokens: SearchGroup<SearchToken<Name>> = [
      ...left.tokens,
      ...right.tokens,
    ];
    return hasExcluded(tokens) ? "excluded-in-or" : { ...span, tokens };
  }
  return "word-or-condition";
}

const atomsOf = <Name extends string>(operand: Operand<Name>) =>
  "failed" in operand ? operand.failed : [operand];

interface Reading<Name extends string> {
  readonly items: readonly Item<Name>[];
  readonly pairs: readonly Pair[];
  readonly groups: readonly Atom<Name>[];
  readonly loneOrs: readonly SearchPart[];
  readonly unsupported: readonly UnsupportedSearchPart[];
}

function readText<Name extends string>(
  text: string,
  names: readonly Name[],
): Reading<Name> {
  const byName = new Map(names.map((name) => [name.toLowerCase(), name]));
  const part = ({ from, to }: Span): SearchPart => ({
    text: text.slice(from, to),
    from,
    to,
  });
  const loneOrs: SearchPart[] = [];
  const unsupported: UnsupportedSearchPart[] = [];
  const unread = (kind: UnsupportedSearchForm, span: Span) =>
    unsupported.push({ kind, ...part(span) });

  const pieces = lex(text);
  const ors = new Set(
    pieces.flatMap((piece, index) =>
      piece.kind === "text" && isOr(pieces, index) ? [piece.from] : [],
    ),
  );
  const { pairs, unpaired } = pairsOf(marksOf(pieces));
  const withOr = pairs.filter((pair) => pair.nearOr);
  for (const pair of pairs)
    if (pair.minusAt !== null)
      unread("excluded-parentheses", {
        from: pair.minusAt,
        to: pair.close + 1,
      });
  for (const pair of withOr)
    if (
      withOr.some((inner) => inner.open > pair.open && inner.close < pair.close)
    )
      unread("nested-parentheses", { from: pair.open, to: pair.close + 1 });

  const read = withOr.reduce(
    (masked, { open, close }) =>
      `${masked.slice(0, open)} ${masked.slice(open + 1, close)} ${masked.slice(close + 1)}`,
    text,
  );
  const items = itemsOf(lex(read), { ors, unpaired }, byName);
  const bounds = [
    ...withOr.map(({ open }) => ({ kind: "open" as const, at: open })),
    ...withOr.map(({ close }) => ({ kind: "close" as const, at: close })),
  ];
  const sequence = [
    ...items.map((item) => ({ at: item.from, item })),
    ...bounds.map((bound) => ({ at: bound.at, bound })),
  ].toSorted((a, b) => a.at - b.at);

  const joined = (left: Operand<Name>, right: Operand<Name>): Operand<Name> => {
    const span = { from: left.from, to: right.to };
    const failed = { ...span, failed: [...atomsOf(left), ...atomsOf(right)] };
    if ("failed" in left || "failed" in right) return failed;
    const group = orOf(left, right);
    if (typeof group !== "string") return group;
    unread(group, span);
    return failed;
  };

  const join = (entries: readonly Entry<Name>[]): Operand<Name>[] => {
    const operands: Operand<Name>[] = [];
    let joining = false;
    for (const [index, entry] of entries.entries()) {
      if (entry.kind === "or") {
        if (
          entries[index - 1]?.kind === "atom" &&
          entries[index + 1]?.kind === "atom"
        )
          joining = true;
        else loneOrs.push(part(entry));
        continue;
      }
      operands.push(joining ? joined(operands.pop()!, entry.atom) : entry.atom);
      joining = false;
    }
    return operands;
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
  return {
    items,
    pairs: withOr,
    groups: join(entriesUntilClose()).flatMap(atomsOf),
    loneOrs,
    unsupported: unsupported.toSorted((a, b) => a.from - b.from),
  };
}

export function parseSearch<const Name extends string>(
  text: string,
  names: readonly Name[],
  onPart?: (part: SearchPart) => void,
): ParsedSearch<Name> {
  const { items, groups, loneOrs, unsupported } = readText(text, names);
  if (onPart)
    for (const { from, to } of items)
      onPart({ text: text.slice(from, to), from, to });
  return {
    terms: groups.flatMap((group) => ("words" in group ? [group.words] : [])),
    tokens: groups.flatMap((group) =>
      "tokens" in group ? [group.tokens] : [],
    ),
    loneOrs,
    unsupported,
  };
}

function itemMarks<Name extends string>(
  text: string,
  item: Item<Name>,
  lone: ReadonlySet<number>,
): SearchMark[] {
  const { from, to } = item;
  if (item.kind === "or")
    return [{ from, to, kind: lone.has(from) ? "skipped-or" : "or" }];
  const { excluded, quoted } = item.term;
  if (item.kind === "word")
    return [
      {
        from,
        to,
        kind: excluded ? "excluded" : quoted ? "phrase" : "word",
        ...(item.openKey && { openKey: item.openKey }),
      },
    ];
  const key = from + (excluded ? 1 : 0);
  const value = key + text.slice(key, to).search(COLON) + 1;
  return [
    ...(excluded ? [{ from, to, kind: "excluded" as const }] : []),
    { from: key, to: value, kind: "key" },
    { from: value, to, kind: "value" },
  ];
}

/** The marks of each term, condition, OR, parenthesis with a meaning and unsupported part, from the reader of parseSearch, ordered by their start, an outer mark before the marks that it holds. */
export function searchMarks(
  text: string,
  names: readonly string[],
): readonly SearchMark[] {
  const { items, pairs, loneOrs, unsupported } = readText(text, names);
  const lone = new Set(loneOrs.map(({ from }) => from));
  const parenthesis = (at: number): SearchMark => ({
    from: at,
    to: at + 1,
    kind: "parenthesis",
  });
  return [
    ...items.flatMap((item) => itemMarks(text, item, lone)),
    ...pairs.flatMap(({ open, close }) => [
      parenthesis(open),
      parenthesis(close),
    ]),
    ...unsupported.map(({ from, to }): SearchMark => ({
      from,
      to,
      kind: "unsupported",
    })),
  ].toSorted((a, b) => (a.from === b.from ? b.to - a.to : a.from - b.from));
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
