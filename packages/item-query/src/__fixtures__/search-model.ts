import type { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import type { SearchTerm } from "@zotlit/shared/search-string";

import type {
  SearchHit,
  SearchIndex,
  SearchIndexState,
  SearchKind,
  SearchPort,
} from "#search.ts";
import { SEARCH_KINDS, searchIndexes } from "#search.ts";

export interface SearchUnit extends SearchHit {
  readonly fields: readonly (readonly string[])[];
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

interface Phrase {
  readonly tokens: readonly string[];
  readonly prefix: boolean;
}

function holds(field: readonly string[], { tokens, prefix }: Phrase): boolean {
  for (let start = 0; start + tokens.length <= field.length; start++) {
    if (
      tokens.every((token, index) =>
        prefix && index === tokens.length - 1
          ? field[start + index]!.startsWith(token)
          : field[start + index] === token,
      )
    )
      return true;
  }
  return false;
}

function matcher(terms: readonly SearchTerm[]) {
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
          coalesce(a.parentItemID, n.parentItemID) as parentItemID, n.text, n.comment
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
    const own = { key, libraryID, itemID, attachmentID: null, parentItemID: itemID };
    units.push({
      ...own,
      kind: "item",
      fields: [
        text("title"),
        text("shortTitle"),
        names,
        text("publicationTitle", "court"),
        year === "0000" ? "" : year,
      ].map(searchTokens),
    });
    const abstract = text("abstractNote");
    if (abstract !== "")
      units.push({ ...own, kind: "abstract", fields: [searchTokens(abstract)] });
  }
  for (const { text, comment, ...annotation } of annotations)
    units.push({
      ...annotation,
      kind: "annotation",
      fields: [searchTokens(text ?? ""), searchTokens(comment ?? "")],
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

/** A plain SearchPort over the units of a database: all terms in one unit, a phrase for each term, exclusion, and the prefix rule of the last term. Hits come in the order kind, key, place of the Library. */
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
          .map(({ fields: _fields, ...hit }) => hit);
        return { hits, indexes: indexes.map((index) => index.coverage) };
      }),
  };
}
