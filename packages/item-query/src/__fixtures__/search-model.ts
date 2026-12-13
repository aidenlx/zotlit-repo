import type { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import type { SearchTerm } from "@zotlit/shared/search-string";

import type {
  FieldMarks,
  MatchRange,
  SearchField,
  SearchHit,
  SearchIndex,
  SearchIndexState,
  SearchKind,
  SearchPort,
  UnitMarks,
} from "#search.ts";
import { SEARCH_KINDS, searchIndexes } from "#search.ts";

interface Token {
  readonly term: string;
  readonly start: number;
  readonly end: number;
}

interface UnitField {
  readonly field: SearchField;
  readonly text: string;
  readonly tokens: readonly Token[];
}

export interface SearchUnit extends SearchHit {
  readonly pageLabel: string | null;
  readonly fields: readonly UnitField[];
}

export interface SearchModelOptions {
  /** The most matches that one index ranks: an index with more keeps the newest of them and cuts its answer. */
  readonly window?: number;
  /** Building reads the units of the first done Items only; Unavailable reads no unit. */
  readonly states?: Partial<Record<SearchIndex, SearchIndexState>>;
}

const TOKEN =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|[[\p{L}\p{N}\p{M}]--[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]]+/gv;
const PREFIX_CHARACTERS = 5;
const WINDOW = 2000;
const CHILD_TYPES = "'attachment', 'note', 'annotation'";

export const searchTokens = (text: string): string[] =>
  Array.from(text.toLowerCase().matchAll(TOKEN), ([token]) => token);

const tokensOf = (text: string): Token[] =>
  Array.from(text.matchAll(TOKEN), (match) => ({
    term: match[0].toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));

const unitField = (field: SearchField, text: string): UnitField => ({
  field,
  text,
  tokens: tokensOf(text),
});

interface Phrase {
  readonly tokens: readonly string[];
  readonly prefix: boolean;
}

function places(
  { tokens: field }: UnitField,
  { tokens, prefix }: Phrase,
): MatchRange[] {
  const found: MatchRange[] = [];
  for (let start = 0; start + tokens.length <= field.length; start++) {
    if (
      tokens.every((token, index) =>
        prefix && index === tokens.length - 1
          ? field[start + index]!.term.startsWith(token)
          : field[start + index]!.term === token,
      )
    )
      found.push([field[start]!.start, field[start + tokens.length - 1]!.end]);
  }
  return found;
}

const holds = (field: UnitField, phrase: Phrase): boolean =>
  places(field, phrase).length > 0;

function phrasesOf(terms: readonly SearchTerm[]) {
  const phrases = terms.flatMap((term, index) => {
    const tokens = searchTokens(term.text);
    return tokens.length === 0 ? [] : [{ term, index, tokens }];
  });
  const last = phrases.at(-1);
  const prefixed =
    last !== undefined &&
    last.index === terms.length - 1 &&
    !last.term.quoted &&
    !last.term.excluded &&
    Array.from(last.tokens.at(-1)!).length >= PREFIX_CHARACTERS;
  const positive = phrases
    .filter(({ term }) => !term.excluded)
    .map((phrase) => ({
      tokens: phrase.tokens,
      prefix: prefixed && phrase === last,
    }));
  const excluded = phrases
    .filter(({ term }) => term.excluded)
    .map(({ tokens }) => ({ tokens, prefix: false }));
  return { positive, excluded };
}

function matcher(terms: readonly SearchTerm[]) {
  const { positive, excluded } = phrasesOf(terms);
  return (unit: SearchUnit): boolean =>
    positive.length > 0 &&
    positive.every((phrase) =>
      unit.fields.some((field) => holds(field, phrase)),
    ) &&
    !excluded.some((phrase) =>
      unit.fields.some((field) => holds(field, phrase)),
    );
}

/** Each search unit of a Zotero database with the words of its fields; the trash and the universe of a dataset are the engine's work. */
export function readSearchUnits(sqlite: DatabaseSync): SearchUnit[] {
  const records = sqlite
    .prepare(
      `select i.itemID, i.key, i.libraryID from items as i
        join itemTypesCombined as t on t.itemTypeID = i.itemTypeID
        where t.typeName not in (${CHILD_TYPES}) order by i.itemID`,
    )
    .all() as { itemID: number; key: string; libraryID: number }[];
  const values = sqlite
    .prepare(
      `select d.itemID, coalesce(b.fieldName, f.fieldName) as name, v.value
        from itemData as d join items as i on i.itemID = d.itemID
        join fieldsCombined as f on f.fieldID = d.fieldID and f.custom = 0
        join itemDataValues as v on v.valueID = d.valueID
        left join baseFieldMappingsCombined as m on m.itemTypeID = i.itemTypeID and m.fieldID = d.fieldID
        left join fieldsCombined as b on b.fieldID = m.baseFieldID`,
    )
    .all() as { itemID: number; name: string; value: string | number }[];
  const creators = sqlite
    .prepare(
      `select ic.itemID, c.firstName, c.lastName, c.fieldMode from itemCreators as ic
        join creators as c on c.creatorID = ic.creatorID order by ic.itemID, ic.orderIndex`,
    )
    .all() as {
    itemID: number;
    firstName: string;
    lastName: string;
    fieldMode: number;
  }[];
  const annotations = sqlite
    .prepare(
      `select n.itemID, i.key, i.libraryID, n.parentItemID as attachmentID,
          coalesce(a.parentItemID, n.parentItemID) as parentItemID, n.text, n.comment, n.pageLabel
        from itemAnnotations as n join items as i on i.itemID = n.itemID
        left join itemAttachments as a on a.itemID = n.parentItemID
        where coalesce(n.text, '') <> '' or coalesce(n.comment, '') <> ''
        order by n.itemID`,
    )
    .all() as {
    itemID: number;
    key: string;
    libraryID: number;
    attachmentID: number;
    parentItemID: number;
    text: string | null;
    comment: string | null;
    pageLabel: string | null;
  }[];
  const fieldsOf = Map.groupBy(values, (value) => value.itemID);
  const namesOf = Map.groupBy(creators, (creator) => creator.itemID);
  const units: SearchUnit[] = [];
  for (const { itemID, key, libraryID } of records) {
    const fields = fieldsOf.get(itemID) ?? [];
    const text = (...names: string[]) =>
      fields
        .filter((field) => names.includes(field.name))
        .map((field) => String(field.value))
        .join("; ");
    const date = text("date");
    const year = /^\d{4}-/.test(date) ? date.slice(0, 4) : "0000";
    const names = (namesOf.get(itemID) ?? [])
      .map((creator) =>
        creator.fieldMode === 1
          ? creator.lastName
          : `${creator.firstName} ${creator.lastName}`,
      )
      .join("; ");
    const own = {
      key,
      libraryID,
      itemID,
      attachmentID: null,
      parentItemID: itemID,
      pageLabel: null,
    };
    units.push({
      ...own,
      kind: "item",
      fields: [
        unitField("title", text("title")),
        unitField("shortTitle", text("shortTitle")),
        unitField("creators", names),
        unitField("venue", text("publicationTitle", "court")),
        unitField("year", year === "0000" ? "" : year),
      ],
    });
    const abstract = text("abstractNote");
    if (abstract !== "")
      units.push({
        ...own,
        kind: "abstract",
        fields: [unitField("abstract", abstract)],
      });
  }
  for (const { text, comment, ...annotation } of annotations)
    units.push({
      ...annotation,
      kind: "annotation",
      fields: [
        unitField("text", text ?? ""),
        unitField("comment", comment ?? ""),
      ],
    });
  return units;
}

function indexedThrough(
  sqlite: DatabaseSync,
  state: SearchIndexState,
): number {
  if (state._tag === "Ready") return Infinity;
  if (state._tag === "Unavailable" || state.done === 0) return -Infinity;
  const row = sqlite
    .prepare("select itemID from items order by itemID limit 1 offset ?")
    .get(state.done - 1) as { itemID: number } | undefined;
  return row?.itemID ?? Infinity;
}

const KIND_ORDER: Readonly<Record<SearchKind, number>> = Object.fromEntries(
  SEARCH_KINDS.map((kind, index) => [kind, index]),
) as Record<SearchKind, number>;

/** A plain SearchPort over the units of a database: all terms in one unit, a phrase for each term, exclusion, and the prefix rule of the last term. Hits come in the order kind, key, place of the Library. The marks are the places of each positive term in each field, by the same rules. */
export function searchModel(
  sqlite: DatabaseSync,
  { window = WINDOW, states = {} }: SearchModelOptions = {},
): SearchPort {
  return {
    find: ({ terms, kinds, libraryIDs }) =>
      Effect.sync(() => {
        const matches = matcher(terms);
        const units = readSearchUnits(sqlite).filter(
          (unit) =>
            kinds.includes(unit.kind) && libraryIDs.includes(unit.libraryID),
        );
        const indexes = searchIndexes(kinds).map((index) => {
          const state = states[index] ?? { _tag: "Ready" };
          const through = indexedThrough(sqlite, state);
          const found = units
            .filter(
              (unit) =>
                (unit.kind === "item") === (index === "items") &&
                unit.itemID <= through &&
                matches(unit),
            )
            .sort((a, b) => b.itemID - a.itemID);
          return {
            coverage: { index, state, cut: found.length > window },
            hits: found.slice(0, window),
          };
        });
        const hits: SearchHit[] = indexes
          .flatMap((index) => index.hits)
          .sort((a, b) => {
            if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
            if (a.key !== b.key) return a.key < b.key ? -1 : 1;
            return (
              libraryIDs.indexOf(a.libraryID) - libraryIDs.indexOf(b.libraryID)
            );
          })
          .map(({ fields: _fields, pageLabel: _pageLabel, ...hit }) => hit);
        return { hits, indexes: indexes.map((index) => index.coverage) };
      }),
    marks: ({ terms, units: requested }) =>
      Effect.sync(() => {
        const { positive } = phrasesOf(terms);
        const units = new Map(
          readSearchUnits(sqlite).map((unit) => [
            `${unit.kind} ${unit.itemID}`,
            unit,
          ]),
        );
        return requested.map(({ kind, itemID }): UnitMarks => {
          const unit = units.get(`${kind} ${itemID}`);
          return {
            pageLabel: unit?.pageLabel ?? null,
            fields: (unit?.fields ?? []).flatMap((field): FieldMarks[] =>
              field.text === ""
                ? []
                : [
                    {
                      field: field.field,
                      text: field.text,
                      ranges: joined(
                        positive.flatMap((phrase) => places(field, phrase)),
                      ),
                    },
                  ],
            ),
          };
        });
      }),
  };
}

function joined(ranges: readonly MatchRange[]): MatchRange[] {
  const merged: [number, number][] = [];
  for (const [start, end] of ranges.toSorted(([a, b], [c, d]) =>
    a === c ? b - d : a - c,
  )) {
    const last = merged.at(-1);
    if (last !== undefined && start < last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
