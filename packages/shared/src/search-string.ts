export interface SearchTerm {
  readonly text: string;
  readonly quoted: boolean;
  readonly excluded: boolean;
}

export interface ParsedSearch<Name extends string> {
  readonly terms: readonly SearchTerm[];
  readonly tokens: { readonly [K in Name]: readonly SearchTerm[] };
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

function lex(text: string): Piece[] {
  return Array.from(text.matchAll(PIECE), ([piece]): Piece => {
    if (SPACE.test(piece)) return { kind: "space" };
    if (!QUOTE.test(piece)) return { kind: "text", text: piece, quoted: false };
    const body = piece.slice(1);
    const text = CLOSE.test(body) ? body.slice(0, -1) : body;
    return { kind: "text", text, quoted: true };
  });
}

function add(list: SearchTerm[], term: SearchTerm): void {
  if (WORD.test(term.text)) list.push(term);
}

export function parseSearch<const Name extends string>(
  text: string,
  names: readonly Name[],
): ParsedSearch<Name> {
  const byName = new Map(names.map((name) => [name.toLowerCase(), name]));
  const terms: SearchTerm[] = [];
  const tokens = Object.fromEntries(
    names.map((name) => [name, [] as SearchTerm[]]),
  ) as Record<Name, SearchTerm[]>;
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
    const value = name === undefined ? word : word.slice(colon + 1);
    const list = name === undefined ? terms : tokens[name];
    if (value === "" && next?.kind === "text" && next.quoted) {
      add(list, { text: next.text, quoted: true, excluded });
      index++;
    } else {
      add(list, { text: value, quoted: false, excluded });
    }
  }
  return { terms, tokens };
}
