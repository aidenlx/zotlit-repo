import type { ZoteroDatabase } from "#client/database.ts";

import type { SearchGroup } from "@zotlit/shared/search-string";
import { sql } from "@zotlit/sqlite";

import type { HitCondition } from "./hit-condition.ts";
import { hitHolds } from "./hit-condition.ts";
import { childTypes } from "./records.ts";
import { countMetaTables } from "./sql/countMetaTables.sql";
import { unitBuildCounts } from "./sql/unitBuildCounts.sql";
import { unitIndexState } from "./sql/unitIndexState.sql";
import { unitRanksBetween } from "./sql/unitRanksBetween.sql";
import { unitRanksIn } from "./sql/unitRanksIn.sql";
import { unitsUnderPapers } from "./sql/unitsUnderPapers.sql";
import type { SearchToken } from "./statements.ts";
import type { WordStarts } from "./unit-limits.ts";
import {
  PAPER_STARTS,
  UNIT_PHRASE_TOKENS,
  UNIT_PREFIX_OR_TERMS,
  UNIT_TERMS,
} from "./unit-limits.ts";
import { UNIT_INDEX_VERSION } from "./units.ts";

export type UnitKind = "annotation" | "abstract" | "note";

export type UnitColumn = "text" | "comment" | "abstract" | "note";

export interface UnitTerm {
  readonly text: string;
  readonly quoted: boolean;
  readonly excluded: boolean;
}

const UNIT_COLUMNS = [
  "text",
  "comment",
  "abstract",
  "note",
] as const satisfies readonly UnitColumn[];

const KIND_OF_COLUMN: Readonly<Record<UnitColumn, UnitKind>> = {
  text: "annotation",
  comment: "annotation",
  abstract: "abstract",
  note: "note",
};

interface UnitPhrase {
  readonly text: string;
  readonly tokens: readonly SearchToken[];
  /** The phrase also matches where its last token is the start of a longer one. */
  readonly prefix: boolean;
  /** The tokens as one word, for a word that an apostrophe or a hyphen joins: o'brien also finds OBrien. */
  readonly joined: string | null;
}

export interface UnitQuery {
  readonly positive: readonly (readonly UnitPhrase[])[];
  readonly excluded: readonly UnitPhrase[];
  /** Each word has one or two Latin letters. So many records match that the newest come first, and not the best. */
  readonly broad: boolean;
  readonly columns: string | null;
  readonly cut: boolean;
  readonly longPhrase: boolean;
  readonly droppedTerms: boolean;
}

const UTF8 = new TextEncoder();
const FROM_UTF8 = new TextDecoder();

const bytesBefore = (text: string, end: number): string =>
  FROM_UTF8.decode(UTF8.encode(text).subarray(0, end));

export const unitTermText = (term: UnitTerm): string =>
  term.text.replaceAll("\0", "").toWellFormed();

export const boundedPhrase = (
  text: string,
  tokens: readonly SearchToken[],
): Pick<UnitPhrase, "text" | "tokens"> =>
  tokens.length <= UNIT_PHRASE_TOKENS
    ? { text, tokens }
    : {
        text: bytesBefore(text, tokens[UNIT_PHRASE_TOKENS - 1]![2]),
        tokens: tokens.slice(0, UNIT_PHRASE_TOKENS),
      };

const JOINER = /^['’ʼ\-‐‑]$/u;

export function joinedForm(
  text: string,
  tokens: readonly SearchToken[],
): string | null {
  if (tokens.length < 2) return null;
  const bytes = UTF8.encode(text);
  const joined = tokens
    .slice(1)
    .every(([, start], index) =>
      JOINER.test(FROM_UTF8.decode(bytes.subarray(tokens[index]![2], start))),
    );
  return joined ? tokens.map(([term]) => term).join("") : null;
}

const SHORT_LATIN_WORD = /^\p{scx=Latin}{1,2}$/u;

export const isBroadWord = (tokens: readonly SearchToken[]): boolean =>
  tokens.length === 1 && SHORT_LATIN_WORD.test(tokens[0]![0]);

/** The words that a citation puts between its names, which no record holds: "and", "et al" and "al." The "&" of "& al." has no letter, so it does not come here. */
function citationWords(
  terms: readonly {
    readonly term: UnitTerm;
    readonly tokens: readonly SearchToken[];
    readonly alone: boolean;
  }[],
): ReadonlySet<number> {
  const wordAt = (index: number) => {
    const { term, tokens, alone } = terms[index] ?? {};
    if (!alone || !term || term.quoted || term.excluded) return null;
    return tokens?.length === 1 ? tokens[0]![0] : null;
  };
  return new Set(
    terms.flatMap((_, index) => {
      const word = wordAt(index);
      if (
        word === "and" ||
        (word === "al" && terms[index]!.term.text === "al.")
      )
        return [index];
      return word === "et" && wordAt(index + 1) === "al"
        ? [index, index + 1]
        : [];
    }),
  );
}

export function unitQuery(
  groups: readonly SearchGroup<UnitTerm>[],
  tokens: readonly (readonly SearchToken[])[],
  {
    kinds,
    starts = PAPER_STARTS,
  }: {
    readonly kinds?: readonly UnitKind[];
    readonly starts?: WordStarts;
  } = {},
): UnitQuery | null {
  if (kinds?.length === 0) return null;
  const terms = groups
    .flatMap((group, place) =>
      group.map((term) => ({ term, group: place, alone: group.length === 1 })),
    )
    .map((entry, index) => ({ ...entry, index, tokens: tokens[index]! }));
  const citation = citationWords(terms);
  const read = terms.filter(({ tokens }) => tokens.length > 0);
  const named = read.filter(({ index }) => !citation.has(index));
  const found = named.some(({ term }) => !term.excluded) ? named : read;
  const kept = found.slice(0, UNIT_TERMS);
  const orTerms = kept.filter(({ term, alone }) => !alone && !term.excluded);
  const fewOrTerms = orTerms.length <= UNIT_PREFIX_OR_TERMS;
  const last = terms.findLast(({ term }) => !term.excluded);
  const phrases = kept.map((entry) => {
    const { term, group, tokens } = entry;
    const phrase = boundedPhrase(unitTermText(term), tokens);
    const characters = Array.from(phrase.tokens.at(-1)![0]).length;
    const word = !term.quoted && !term.excluded;
    return {
      ...phrase,
      group,
      excluded: term.excluded,
      prefix:
        word &&
        fewOrTerms &&
        characters >= (entry === last ? starts.last : starts.earlier),
      joined: word ? joinedForm(phrase.text, phrase.tokens) : null,
      broad: word && isBroadWord(tokens),
      long: phrase.tokens.length < tokens.length,
    };
  });
  const positive = phrases.filter(({ excluded }) => !excluded);
  if (positive.length === 0) return null;
  const only = new Set(kinds);
  const columns = UNIT_COLUMNS.filter((column) =>
    only.has(KIND_OF_COLUMN[column]),
  );
  const longPhrase = phrases.some(({ long }) => long);
  const droppedTerms = found.length > UNIT_TERMS;
  return {
    positive: Map.groupBy(positive, ({ group }) => group)
      .values()
      .toArray(),
    excluded: phrases.filter(({ excluded }) => excluded),
    broad: orTerms.length === 0 && positive.every(({ broad }) => broad),
    columns:
      kinds === undefined || columns.length === UNIT_COLUMNS.length
        ? null
        : `{${columns.join(" ")}}`,
    cut: droppedTerms || longPhrase,
    longPhrase,
    droppedTerms,
  };
}

const quoted = (text: string): string => `"${text.replaceAll('"', '""')}"`;

const formsOf = ({
  text,
  prefix,
  joined,
}: Omit<UnitPhrase, "tokens">): string[] =>
  (joined === null ? [text] : [text, joined]).flatMap((form) =>
    prefix ? [quoted(form), `${quoted(form)} *`] : [quoted(form)],
  );

export const phraseForms = (phrase: Omit<UnitPhrase, "tokens">): string =>
  formsOf(phrase).join(" OR ");

export function unitMatch(query: UnitQuery): string {
  const body = query.positive
    .map((group) => {
      const [first, ...others] = group.flatMap(formsOf);
      return others.length === 0
        ? first!
        : `(${[first, ...others].join(" OR ")})`;
    })
    .join(" AND ");
  const expression =
    query.excluded.length === 0
      ? body
      : `(${body}) NOT (${query.excluded.map(phraseForms).join(" OR ")})`;
  return query.columns === null
    ? expression
    : `${query.columns} : (${expression})`;
}

export function unitTokens(
  db: ZoteroDatabase,
  texts: readonly string[],
): SearchToken[][] {
  if (texts.length === 0) return [];
  return db
    .all<{ tokens: string }>(
      sql`select zot_tokens(j.value) as tokens from json_each(${JSON.stringify(texts)}) as j order by j.key`,
    )
    .map((row) => JSON.parse(row.tokens) as SearchToken[]);
}

export interface UnitRow {
  readonly kind: UnitKind;
  readonly key: string;
  readonly itemID: number;
  readonly attachmentID: number | null;
  readonly parentItemID: number;
  readonly libraryID: number;
  readonly modified: string;
  readonly score: number;
}

export interface UnitRank {
  readonly unitID: number;
  readonly rank: number;
}

export interface UnitWindowRanks {
  readonly more: boolean;
  readonly ranks: readonly UnitRank[];
}

export function unitWindowRanks(
  db: ZoteroDatabase,
  {
    match,
    broad,
    window,
    below = Number.MAX_SAFE_INTEGER,
    above = 0,
  }: {
    readonly match: string;
    readonly broad: boolean;
    readonly window: number;
    readonly below?: number | undefined;
    readonly above?: number | undefined;
  },
): UnitWindowRanks {
  const rows = db.all(
    unitRanksBetween({
      match,
      broad: Number(broad),
      below,
      above,
      limit: window + 1,
    }),
  ) as UnitRank[];
  return { more: rows.length > window, ranks: rows.slice(0, window) };
}

export function unitsOfPapers(
  db: ZoteroDatabase,
  paperIDs: readonly number[],
): number[] {
  return db
    .all(unitsUnderPapers({ paperIDs: JSON.stringify(paperIDs) }))
    .map(({ unitID }) => unitID);
}

export function unitSetRanks(
  db: ZoteroDatabase,
  {
    match,
    broad,
    unitIDs,
  }: {
    readonly match: string;
    readonly broad: boolean;
    readonly unitIDs: readonly number[];
  },
): UnitRank[] {
  if (unitIDs.length === 0) return [];
  return db.all(
    unitRanksIn({
      match,
      broad: Number(broad),
      first: Math.min(...unitIDs),
      last: Math.max(...unitIDs),
      unitIDs: JSON.stringify(unitIDs),
    }),
  ) as UnitRank[];
}

export function unitWindowRows(
  db: ZoteroDatabase,
  {
    ranks,
    libraryIDs,
    hit,
  }: {
    readonly ranks: readonly UnitRank[];
    readonly libraryIDs: readonly number[];
    readonly hit: HitCondition | null;
  },
): UnitRow[] {
  const rankOf = new Map(ranks.map(({ unitID, rank }) => [unitID, rank]));
  return db
    .all<Omit<UnitRow, "score"> & { unitID: number }>(
      sql`with s as materialized (
          select u.unitID, u.kind, u.key, u.itemID, u.libraryID, r.key as place
          from json_each(${JSON.stringify(ranks.map(({ unitID }) => unitID))}) as r
          cross join unitIndexUnits as u on u.unitID = r.value
          cross join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = u.libraryID
        )
        select s.unitID, s.kind, s.key, s.itemID, a.itemID as attachmentID, p.itemID as parentItemID, s.libraryID, i.dateModified as modified
        from s cross join items as i on i.itemID = s.itemID and i.key = s.key and i.libraryID = s.libraryID
        left join itemAnnotations as n on s.kind = 'annotation' and n.itemID = i.itemID
        left join itemAttachments as a on a.itemID = n.parentItemID
        left join itemNotes as o on s.kind = 'note' and o.itemID = i.itemID
        cross join items as p on p.itemID = case s.kind when 'annotation' then a.parentItemID when 'note' then o.parentItemID else i.itemID end
        cross join itemTypesCombined as t on t.itemTypeID = p.itemTypeID
        where t.typeName not in (${childTypes})
          and i.itemID not in (select itemID from deletedItems)
          and p.itemID not in (select itemID from deletedItems)
          and (s.kind <> 'annotation' or a.itemID not in (select itemID from deletedItems))
          and ${hitHolds(hit, { unit: sql`s.itemID`, attachment: sql`a.itemID`, paper: sql`p.itemID`, color: sql`n.color` })}
        order by s.place`,
    )
    .map(({ unitID, ...row }) => ({ ...row, score: -rankOf.get(unitID)! }));
}

export type UnitRange = [start: number, end: number];

export type UnitIndexMeta =
  | { readonly _tag: "outdated" }
  | { readonly _tag: "building"; readonly cursor: number }
  | { readonly _tag: "ready" };

export function readUnitIndexMeta(db: ZoteroDatabase): UnitIndexMeta {
  if (db.get(countMetaTables())!.count < 2) return { _tag: "outdated" };
  const { version, tokenizer, itemTokenizer, cursor } =
    db.get(unitIndexState())!;
  if (
    version !== UNIT_INDEX_VERSION ||
    tokenizer === null ||
    tokenizer !== itemTokenizer
  )
    return { _tag: "outdated" };
  return cursor === null ? { _tag: "ready" } : { _tag: "building", cursor };
}

export function unitBuildProgress(
  db: ZoteroDatabase,
  cursor: number,
): { readonly done: number; readonly total: number } {
  return db.get(unitBuildCounts({ cursor }))!;
}
