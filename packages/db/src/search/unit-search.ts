import type { ZoteroDatabase } from "#client/database.ts";

import type { SearchGroup } from "@zotlit/shared/search-string";
import { isUnspaced } from "@zotlit/shared/text-norm";
import { sql } from "@zotlit/sqlite";

import type { HitCondition } from "./hit-condition.ts";
import { hitHolds } from "./hit-condition.ts";
import { insideRows } from "./inside-rows.ts";
import { childTypes } from "./records.ts";
import { countMetaTables } from "./sql/countMetaTables.sql";
import { unitBuildCounts } from "./sql/unitBuildCounts.sql";
import { unitIndexState } from "./sql/unitIndexState.sql";
import { unitRanksBetween } from "./sql/unitRanksBetween.sql";
import { unitRanksIn } from "./sql/unitRanksIn.sql";
import { unitsUnderPapers } from "./sql/unitsUnderPapers.sql";
import type { SearchToken } from "./statements.ts";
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

interface UnitPhrase {
  readonly text: string;
  readonly tokens: readonly SearchToken[];
  /** The phrase also matches where its last token is the start of a longer one. */
  readonly prefix: boolean;
  /** For one word that also matches letters inside a longer word: the least length of the ends in the ends table. */
  readonly inside: number | null;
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
    return {
      ...phrase,
      group,
      excluded: term.excluded,
      prefix: partial && characters >= lengths.start,
      inside:
        partial && tokens.length === 1 && characters >= lengths.inside
          ? lengths.inside
          : null,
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

/** Prototype only: which levers of the probe are on. */
export const levers = (): Readonly<Record<string, boolean>> =>
  (globalThis as { __levers?: Record<string, boolean> }).__levers ?? {};

const quoted = (text: string): string => `"${text.replaceAll('"', '""')}"`;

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

const excludedForms = ({ excluded }: UnitQuery): string | null =>
  excluded.length === 0 ? null : excluded.map(phraseForms).join(" OR ");

export function unitMatch(query: UnitQuery): string {
  const body = query.positive
    .map((group) => oneOf(group.flatMap(formsOf)))
    .join(" AND ");
  const excluded = excludedForms(query);
  return inColumns(
    query,
    excluded === null ? body : `(${body}) NOT (${excluded})`,
  );
}

/**
 * The second pass of a search, for its inside hits. A row is an inside hit when each word group of the search matches it by a word, by the start of a word or by letters inside a word, no excluded term matches it, and at least one group matches only by letters inside a word.
 *
 * An ends table holds the whole words too, so it answers a group alone when each term of the group can match inside a word.
 */
export interface InsideMatch {
  /** For the ends table: the groups that it answers alone. */
  readonly ends: string | null;
  /** For the word index: the groups with no term that can match inside a word. */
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
export function insideMatch(query: UnitQuery): InsideMatch | null {
  if (levers().oneInside) {
    const alone = query.positive.map((group) =>
      group.flatMap(({ text, inside, prefix, tokens }) =>
        inside !== null
          ? [`${quoted(text)} *`]
          : !prefix && tokens.length === 1
            ? [quoted(text)]
            : [],
      ),
    );
    if (
      query.positive.some((group) =>
        group.some(({ inside }) => inside !== null),
      ) &&
      alone.every((group, at) => group.length === query.positive[at]!.length)
    )
      return {
        ends: alone.map(oneOf).join(" AND "),
        words: null,
        either: [],
        strict: unitMatch(query),
        excluded: ((form) => form && inColumns(query, form))(
          excludedForms(query),
        ),
      };
  }
  const groups = query.positive.map((group) => {
    const { ends = [], words = [] } = Object.groupBy(group, ({ inside }) =>
      inside === null ? "words" : "ends",
    );
    return {
      ends: ends.map(({ text }) => `${quoted(text)} *`),
      words: words.flatMap(formsOf),
    };
  });
  if (groups.every(({ ends }) => ends.length === 0)) return null;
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
    window,
    below = Number.MAX_SAFE_INTEGER,
    above = 0,
  }: {
    readonly match: string;
    readonly window: number;
    readonly below?: number | undefined;
    readonly above?: number | undefined;
  },
): UnitWindowRanks {
  const rows = db.all(
    levers().noRank
      ? sql`select rowid as unitID, 0 as rank from unitIndex where unitIndex match ${match} and rowid < ${below} and rowid > ${above} order by rowid desc limit ${window + 1}`
      : levers().engineRank
        ? sql`select rowid as unitID, zot_rank(unitIndex, 2, 3, 1, 2) as rank from unitIndex where unitIndex match ${match} and rowid < ${below} and rowid > ${above} order by rowid desc limit ${window + 1}`
        : unitRanksBetween({ match, below, above, limit: window + 1 }),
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
    unitIDs,
  }: { readonly match: string; readonly unitIDs: readonly number[] },
): UnitRank[] {
  if (unitIDs.length === 0) return [];
  return db.all(
    unitRanksIn({
      match,
      first: Math.min(...unitIDs),
      last: Math.max(...unitIDs),
      unitIDs: JSON.stringify(unitIDs),
    }),
  ) as UnitRank[];
}

interface UnitScope {
  readonly libraryIDs: readonly number[];
  readonly hit: HitCondition | null;
}

/** The caller defines `s` in a `with` clause: the units to read, with the columns unitID, kind, key, itemID and libraryID. */
const visibleUnits = (hit: HitCondition | null) =>
  sql`select s.unitID, s.kind, s.key, s.itemID, a.itemID as attachmentID, p.itemID as parentItemID, s.libraryID, i.dateModified as modified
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

type VisibleUnit = Omit<UnitRow, "score"> & { readonly unitID: number };

export function unitWindowRows(
  db: ZoteroDatabase,
  {
    ranks,
    libraryIDs,
    hit,
  }: UnitScope & { readonly ranks: readonly UnitRank[] },
): UnitRow[] {
  const rankOf = new Map(ranks.map(({ unitID, rank }) => [unitID, rank]));
  if (levers().storedRows && hit === null)
    return db
      .all<VisibleUnit>(
        sql`select u.unitID, u.kind, u.key, u.itemID, u.attachmentID, u.parentItemID, u.libraryID, u.modified
          from json_each(${JSON.stringify(ranks.map(({ unitID }) => unitID))}) as r
          cross join unitIndexUnits as u on u.unitID = r.value
          where u.libraryID in (select value from json_each(${JSON.stringify(libraryIDs)}))
            and u.itemID not in (select itemID from deletedItems)
            and u.parentItemID not in (select itemID from deletedItems)
            and (u.attachmentID is null or u.attachmentID not in (select itemID from deletedItems))
          order by r.key`,
      )
      .map(({ unitID, ...row }) => ({ ...row, score: -rankOf.get(unitID)! }));
  return db
    .all<VisibleUnit>(
      sql`with s as materialized (
          select u.unitID, u.kind, u.key, u.itemID, u.libraryID, r.key as place
          from json_each(${JSON.stringify(ranks.map(({ unitID }) => unitID))}) as r
          cross join unitIndexUnits as u on u.unitID = r.value
          cross join json_each(${JSON.stringify(libraryIDs)}) as l on l.value = u.libraryID
        )
        ${visibleUnits(hit)} order by s.place`,
    )
    .map(({ unitID, ...row }) => ({ ...row, score: -rankOf.get(unitID)! }));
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
  return db.all<VisibleUnit>(
    sql`with s as not materialized (
        select e.id as unitID, u.kind, u.key, u.itemID, u.libraryID
        from ${insideRows(UNIT_TEXTS, match)} as e cross join unitIndexUnits as u on u.unitID = e.id
        where u.kind in (select value from json_each(${JSON.stringify(kinds)}))
          and u.libraryID in (select value from json_each(${JSON.stringify(libraryIDs)}))
          and ${within === undefined ? sql`1` : sql`u.parentItemID in (select value from json_each(${JSON.stringify(within)}))`}
      )
      ${visibleUnits(hit)} limit ${limit}`,
  );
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
