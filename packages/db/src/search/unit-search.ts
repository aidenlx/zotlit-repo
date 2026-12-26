import type { ZoteroDatabase } from "#client/database.ts";

import type { SearchGroup } from "@zotlit/shared/search-string";
import { isUnspaced } from "@zotlit/shared/text-norm";
import type { Sql } from "@zotlit/sqlite";
import { sql } from "@zotlit/sqlite";

import type { HitCondition } from "./hit-condition.ts";
import { hitHolds } from "./hit-condition.ts";
import { insideRows } from "./inside-rows.ts";
import { childTypes } from "./records.ts";
import { countMetaTables } from "./sql/countMetaTables.sql";
import { unitBuildCounts } from "./sql/unitBuildCounts.sql";
import { unitIndexState } from "./sql/unitIndexState.sql";
import { unitRanksBelow } from "./sql/unitRanksBelow.sql";
import { unitRanksIn } from "./sql/unitRanksIn.sql";
import { unitsUnderPapers } from "./sql/unitsUnderPapers.sql";
import type { ItemRank, ItemWindowRanks, SearchToken } from "./statements.ts";
import type { TextIndex } from "./text-index.ts";
import { UNIT_TEXTS } from "./text-index.ts";
import type { WordLengths } from "./unit-limits.ts";
import {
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

export interface UnitPhrase {
  readonly text: string;
  readonly quoted: boolean;
  readonly tokens: readonly SearchToken[];
  /** The phrase also matches where its last token is the start of a longer one. */
  readonly prefix: boolean;
  /** For one word that also matches letters inside a longer word: the least length of the ends in the ends table. */
  readonly inside: number | null;
  /** One word that is shorter than each end of a longer word in the ends table, and that matches no start of a longer word. So the ends table finds it only as a whole word. */
  readonly wholeInEnds: boolean;
  /** The tokens as one word, for a word that an apostrophe or a hyphen joins: o'brien also finds OBrien. */
  readonly joined: string | null;
}

export interface UnitQuery {
  readonly positive: readonly (readonly UnitPhrase[])[];
  readonly excluded: readonly UnitPhrase[];
  /** The search is one word of one or two Latin letters, so the score of a word start says little: those papers come in the order of their last change. */
  readonly broad: boolean;
  readonly columns: string | null;
  readonly cut: boolean;
  readonly longPhrase: boolean;
  readonly droppedTerms: boolean;
  /** A word has fewer characters than it needs to match each longer word that holds it: those of a match inside a word, or for a word of several tokens, those of a word start in its last token. */
  readonly hasShortWord: boolean;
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

export function unitQuery(
  groups: readonly SearchGroup<UnitTerm>[],
  tokens: readonly (readonly SearchToken[])[],
  {
    lengths,
    kinds,
  }: {
    readonly lengths: WordLengths;
    readonly kinds?: readonly UnitKind[];
  },
): UnitQuery | null {
  if (kinds?.length === 0) return null;
  const found = groups
    .flatMap((group, place) =>
      group.map((term) => ({ term, group: place, alone: group.length === 1 })),
    )
    .map((entry, index) => ({ ...entry, tokens: tokens[index]! }))
    .filter(({ tokens }) => tokens.length > 0);
  const kept = found.slice(0, UNIT_TERMS);
  const orTerms = kept.filter(({ term, alone }) => !alone && !term.excluded);
  const fewOrTerms = orTerms.length <= UNIT_PREFIX_OR_TERMS;
  const phrases = kept.map(({ term, group, tokens }) => {
    const phrase = boundedPhrase(unitTermText(term), tokens);
    const last = phrase.tokens.at(-1)![0];
    const characters = Array.from(last).length;
    const word = !term.quoted && !term.excluded;
    const partial = word && fewOrTerms;
    const prefix = partial && characters >= lengths.start;
    return {
      ...phrase,
      group,
      quoted: term.quoted,
      excluded: term.excluded,
      prefix,
      inside:
        partial && tokens.length === 1 && characters >= lengths.inside
          ? lengths.inside
          : null,
      wholeInEnds:
        !prefix && tokens.length === 1 && characters < lengths.inside,
      joined: word ? joinedForm(phrase.text, phrase.tokens) : null,
      broad: word && isBroadWord(tokens),
      short:
        word &&
        characters < (tokens.length === 1 ? lengths.inside : lengths.start) &&
        !isUnspaced(last.codePointAt(0)!),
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
    broad: positive.length === 1 && positive[0]!.broad,
    columns:
      kinds === undefined || columns.length === UNIT_COLUMNS.length
        ? null
        : `{${columns.join(" ")}}`,
    cut: droppedTerms || longPhrase,
    longPhrase,
    droppedTerms,
    hasShortWord: phrases.some(({ short }) => short),
  };
}

export const quoted = (text: string): string =>
  `"${text.replaceAll('"', '""')}"`;

type PhraseForms = Pick<UnitPhrase, "text" | "prefix" | "joined">;

const formsOf = ({ text, prefix, joined }: PhraseForms): string[] =>
  (joined === null ? [text] : [text, joined]).flatMap((form) =>
    prefix ? [quoted(form), `${quoted(form)} *`] : [quoted(form)],
  );

export const phraseForms = (phrase: PhraseForms): string =>
  formsOf(phrase).join(" OR ");

const oneOf = (forms: readonly string[]): string =>
  forms.length === 1 ? forms[0]! : `(${forms.join(" OR ")})`;

const inColumns = ({ columns }: UnitQuery, expression: string): string =>
  columns === null ? expression : `${columns} : (${expression})`;

export const excludedForms = ({ excluded }: UnitQuery): string | null =>
  excluded.length === 0 ? null : excluded.map(phraseForms).join(" OR ");

export const allGroups = (groups: UnitQuery["positive"]): string =>
  groups.map((group) => oneOf(group.flatMap(formsOf))).join(" AND ");

export function unitMatch(query: UnitQuery): string {
  const body = allGroups(query.positive);
  const excluded = excludedForms(query);
  return inColumns(
    query,
    excluded === null ? body : `(${body}) NOT (${excluded})`,
  );
}

/**
 * The second pass of a search, for its inside hits. A row is an inside hit when each word group of the search matches it by a word, by the start of a word or by letters inside a word, no excluded term matches it, and at least one group matches only by letters inside a word.
 *
 * An ends table holds the whole words too, so it answers a group alone when each term of the group can match inside a word. When each other term of the search is a word that the table finds only as a whole word (`wholeInEnds`), it answers all groups: a second list from the word index is slow, because a short word is in most texts.
 */
export interface InsideMatch {
  /** For the ends table: the groups that it answers alone. */
  readonly ends: string | null;
  /** For the word index: the groups with no term for the ends table. */
  readonly words: string | null;
  /** The OR groups with terms of both sorts: a row matches one of the two tables. */
  readonly either: readonly {
    readonly ends: string;
    readonly words: string;
  }[];
  /** For the word index: the match of the first pass. Or its row IDs, when that pass read them all: the match is not read again. */
  readonly strict: string | readonly number[];
  /** For the word index: the excluded terms. */
  readonly excluded: string | null;
}

/** Null when no term can match inside a word. */
export function insideMatch(
  query: UnitQuery,
  { columns, endsColumns }: TextIndex,
): InsideMatch | null {
  const terms = query.positive.flat();
  if (terms.every(({ inside }) => inside === null)) return null;
  const endsAnswerAll =
    endsColumns.length === columns.length &&
    terms.every(({ inside, wholeInEnds }) => inside !== null || wholeInEnds);
  const groups = query.positive.map((group) => {
    const { ends = [], words = [] } = Object.groupBy(group, ({ inside }) =>
      inside !== null || endsAnswerAll ? "ends" : "words",
    );
    return {
      ends: ends.map(({ text, inside }) =>
        inside === null ? quoted(text) : `${quoted(text)} *`,
      ),
      words: words.flatMap(formsOf),
    };
  });
  const only = (table: "ends" | "words", other: "ends" | "words") => {
    const alone = groups.filter((group) => group[other].length === 0);
    return alone.length === 0
      ? null
      : alone.map((group) => oneOf(group[table])).join(" AND ");
  };
  const inWords = (expression: string | null) =>
    expression && inColumns(query, expression);
  return {
    ends: only("ends", "words"),
    words: inWords(only("words", "ends")),
    either: groups
      .filter(({ ends, words }) => ends.length > 0 && words.length > 0)
      .map(({ ends, words }) => ({
        ends: oneOf(ends),
        words: inWords(oneOf(words))!,
      })),
    strict: unitMatch(query),
    excluded: inWords(excludedForms(query)),
  };
}

/** The search of one word without the word starts, for the hits that hold the whole word. Null when the search has more words or matches no start. */
export function wholeWordQuery(query: UnitQuery): UnitQuery | null {
  const [phrase, ...others] = query.positive.flat();
  return others.length > 0 || !phrase!.prefix
    ? null
    : { ...query, positive: [[{ ...phrase!, prefix: false }]] };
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

export function unitWindowRanks(
  db: ZoteroDatabase,
  {
    match,
    window,
    below = Number.MAX_SAFE_INTEGER,
  }: {
    readonly match: string;
    readonly window: number;
    readonly below?: number | undefined;
  },
): ItemWindowRanks {
  const rows = db.all(
    unitRanksBelow({ match, below, limit: window + 1 }),
  ) as ItemRank[];
  return { more: rows.length > window, ranks: rows.slice(0, window) };
}

export function unitItemIDsOfPapers(
  db: ZoteroDatabase,
  paperIDs: readonly number[],
): number[] {
  return db
    .all(unitsUnderPapers({ paperIDs: JSON.stringify(paperIDs) }))
    .map(({ itemID }) => itemID);
}

export function unitSetRanks(
  db: ZoteroDatabase,
  {
    match,
    itemIDs,
  }: { readonly match: string; readonly itemIDs: readonly number[] },
): ItemRank[] {
  if (itemIDs.length === 0) return [];
  return db.all(
    unitRanksIn({
      match,
      first: Math.min(...itemIDs),
      last: Math.max(...itemIDs),
      itemIDs: JSON.stringify(itemIDs),
    }),
  ) as ItemRank[];
}

interface UnitScope {
  readonly libraryIDs: readonly number[];
  readonly hit: HitCondition | null;
}

/** `source` is the body of a common table expression that gives the itemID, kind, key and libraryID of units. */
const visibleUnits = (source: Sql, hit: HitCondition | null) =>
  sql<VisibleUnit>`with s as ${source}
    select s.kind, s.key, s.itemID, a.itemID as attachmentID, p.itemID as parentItemID, s.libraryID, i.dateModified as modified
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
      and ${hitHolds(hit, { unit: sql`s.itemID`, attachment: sql`a.itemID`, paper: sql`p.itemID`, color: sql`n.color` })}`;

type VisibleUnit = Omit<UnitRow, "score">;

export function unitWindowRows(
  db: ZoteroDatabase,
  {
    ranks,
    libraryIDs,
    hit,
  }: UnitScope & { readonly ranks: readonly ItemRank[] },
): UnitRow[] {
  const source = sql`materialized (
    select u.itemID, u.kind, u.key, u.libraryID
    from json_each(${JSON.stringify(ranks.map(({ itemID }) => itemID))}) as r
    cross join unitIndexUnits as u on u.itemID = r.value
    cross join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = u.libraryID
  )`;
  const units = new Map(
    db.all(visibleUnits(source, hit)).map((unit) => [unit.itemID, unit]),
  );
  return ranks.flatMap(({ itemID, rank }) => {
    const unit = units.get(itemID);
    return unit === undefined ? [] : [{ ...unit, score: -rank }];
  });
}

export function insideUnits(
  db: ZoteroDatabase,
  match: InsideMatch,
  {
    kinds,
    within,
    libraryIDs,
    hit,
    limit,
  }: UnitScope & {
    readonly kinds: readonly UnitKind[];
    readonly within: readonly number[] | undefined;
    readonly limit: number;
  },
): VisibleUnit[] {
  const source = sql`not materialized (
    select u.itemID, u.kind, u.key, u.libraryID
    from ${insideRows(UNIT_TEXTS, match)} as e cross join unitIndexUnits as u on u.itemID = e.id
    where u.kind in (select value from json_each(${JSON.stringify(kinds)}))
      and u.libraryID in (select value from json_each(${JSON.stringify(libraryIDs)}))
      and ${within === undefined ? sql`1` : sql`u.parentItemID in (select value from json_each(${JSON.stringify(within)}))`}
  )`;
  return db.all<VisibleUnit>(sql`${visibleUnits(source, hit)} limit ${limit}`);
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
