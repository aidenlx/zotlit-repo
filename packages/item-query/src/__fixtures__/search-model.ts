import type { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";

import type { WordLengths } from "@zotlit/db/search/limits";
import {
  PAPER_LENGTHS,
  textLengths,
  UNIT_PREFIX_OR_TERMS,
  UNIT_WINDOW,
} from "@zotlit/db/search/limits";
import { searchFold } from "@zotlit/shared/search-fold";
import type { SearchGroup } from "@zotlit/shared/search-string";

import type { CitationsModel } from "./citations-model.ts";
import { modelCitations } from "./citations-model.ts";

import type {
  FieldMarks,
  FoundUnits,
  HitCondition,
  MatchRange,
  SearchCursor,
  SearchField,
  SearchHit,
  SearchIndex,
  SearchIndexState,
  SearchKind,
  SearchPort,
  SearchRequest,
  UnitMarks,
} from "#search.ts";
import { NO_PDF_TEXT, noCitations, SEARCH_KINDS, searchIndexes } from "#search.ts";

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
  readonly citations?: CitationsModel;
  readonly textStart?: number;
  readonly window?: number;
  readonly states?: Partial<Record<SearchIndex, SearchIndexState>>;
}

const TOKEN =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|[[\p{L}\p{N}\p{M}]--[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]]+/gv;
const CHILD_TYPES = "'attachment', 'note', 'annotation'";

const BLOCK_END = /<\/(?:p|h[1-6]|li|blockquote|pre|div)>/g;
const TAG = /<[^>]*>/g;

const noteText = (html: string): string =>
  html
    .replaceAll(BLOCK_END, "\n")
    .replaceAll(TAG, "")
    .replaceAll(/\n+/g, "\n");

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
  readonly inside: boolean;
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

function placesInside(
  { tokens: field }: UnitField,
  { tokens, inside }: Phrase,
): MatchRange[] {
  const [word] = tokens;
  if (!inside || word === undefined) return [];
  return field.flatMap(({ term, start }) =>
    Array.from({ length: term.length }, (_, at) => at)
      .filter((at) => at > 0 && term.startsWith(word, at))
      .map((at): MatchRange => [start + at, start + at + word.length]),
  );
}

const holds = (field: UnitField, phrase: Phrase): boolean =>
  places(field, phrase).length > 0;

const holdsInside = (field: UnitField, phrase: Phrase): boolean =>
  placesInside(field, phrase).length > 0;

function phrasesOf(groups: readonly SearchGroup[], lengths: WordLengths) {
  const phrases = groups
    .flatMap((group, place) => group.map((term) => ({ term, group: place })))
    .map(({ term, group }) => ({
      term,
      group,
      tokens: searchTokens(term.text),
    }))
    .filter(({ tokens }) => tokens.length > 0);
  const grouped = Map.groupBy(
    phrases.filter(({ term }) => !term.excluded),
    ({ group }) => group,
  )
    .values()
    .toArray();
  const fewOrTerms =
    grouped.flatMap((group) => (group.length > 1 ? group : [])).length <=
    UNIT_PREFIX_OR_TERMS;
  const positive = grouped.map((group) =>
    group.map(({ term, tokens }) => {
      const letters = Array.from(tokens.at(-1)!).length;
      const partial = fewOrTerms && !term.quoted;
      return {
        tokens,
        prefix: partial && letters >= lengths.start,
        inside: partial && tokens.length === 1 && letters >= lengths.inside,
      };
    }),
  );
  const excluded = phrases
    .filter(({ term }) => term.excluded)
    .map(({ tokens }) => ({ tokens, prefix: false, inside: false }));
  return { positive, excluded };
}

const phrasesByKind = (groups: readonly SearchGroup[], textStart?: number) => {
  const ofPaper = phrasesOf(groups, PAPER_LENGTHS);
  const ofText = phrasesOf(groups, textLengths(textStart));
  return (kind: SearchKind) => (kind === "item" ? ofPaper : ofText);
};

type Hold = (field: UnitField, phrase: Phrase) => boolean;

function matcher(groups: readonly SearchGroup[], textStart?: number) {
  const phrases = phrasesByKind(groups, textStart);
  return (unit: SearchUnit): "words" | "inside" | null => {
    const { positive, excluded } = phrases(unit.kind);
    const held = (phrase: Phrase, hold: Hold) =>
      unit.fields.some((field) => hold(field, phrase));
    const each = (hold: Hold) =>
      positive.every((group) => group.some((phrase) => held(phrase, hold)));
    if (
      positive.length === 0 ||
      excluded.some((phrase) => held(phrase, holds))
    )
      return null;
    if (each(holds)) return "words";
    return each((field, phrase) => holds(field, phrase) || holdsInside(field, phrase))
      ? "inside"
      : null;
  };
}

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
  const notes = sqlite
    .prepare(
      `select o.itemID, i.key, i.libraryID, o.parentItemID, o.note
        from itemNotes as o join items as i on i.itemID = o.itemID
        join itemTypesCombined as t on t.itemTypeID = i.itemTypeID
        where t.typeName = 'note' and o.parentItemID is not null
        order by o.itemID`,
    )
    .all() as {
    itemID: number;
    key: string;
    libraryID: number;
    parentItemID: number;
    note: string;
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
  for (const { note, ...child } of notes) {
    const text = noteText(note);
    if (text !== "")
      units.push({
        ...child,
        kind: "note",
        attachmentID: null,
        pageLabel: null,
        fields: [unitField("note", text)],
      });
  }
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

function hitTest(
  sqlite: DatabaseSync,
  hit: HitCondition | null,
): (unit: SearchHit) => boolean {
  if (hit === null) return () => true;
  const colors = new Map(
    (
      sqlite
        .prepare("select itemID, color from itemAnnotations")
        .all() as { itemID: number; color: string | null }[]
    ).map(({ itemID, color }) => [itemID, color]),
  );
  const tags = Map.groupBy(
    sqlite
      .prepare(
        "select it.itemID, t.name from itemTags as it join tags as t on t.tagID = it.tagID",
      )
      .all() as { itemID: number; name: string }[],
    ({ itemID }) => itemID,
  );
  const has = (itemID: number, name: string) =>
    tags.get(itemID)?.some((tag) => tag.name === name) ?? false;
  const tagged = (unit: SearchHit, names: readonly string[]) =>
    names.some(
      (name) =>
        has(unit.itemID, name) ||
        (unit.attachmentID !== null && has(unit.attachmentID, name)) ||
        has(unit.parentItemID, name),
    );
  return (unit) => {
    const color =
      unit.kind === "annotation" ? (colors.get(unit.itemID) ?? null) : null;
    return (
      (hit.colors === null ||
        (color !== null && hit.colors.includes(color))) &&
      !(color !== null && hit.notColors.includes(color)) &&
      hit.tags.every((names) => tagged(unit, names)) &&
      !tagged(unit, hit.notTags)
    );
  };
}

const KIND_ORDER: Readonly<Record<SearchKind, number>> = Object.fromEntries(
  SEARCH_KINDS.map((kind, index) => [kind, index]),
) as Record<SearchKind, number>;

export function searchModel(
  sqlite: DatabaseSync,
  {
    textStart,
    window = UNIT_WINDOW,
    states = {},
    citations,
  }: SearchModelOptions = {},
): SearchPort {
  const read = (
    { terms, kinds, libraryIDs, hit, within }: SearchRequest,
    cursor?: SearchCursor,
  ): FoundUnits => {
    const matches = matcher(terms, textStart);
    const passes = hitTest(sqlite, hit);
    const trashed = new Set(
      (
        sqlite.prepare("select itemID from deletedItems").all() as {
          itemID: number;
        }[]
      ).map(({ itemID }) => itemID),
    );
    const visible = (unit: SearchUnit) =>
      [unit.itemID, unit.attachmentID, unit.parentItemID].every(
        (itemID) => itemID === null || !trashed.has(itemID),
      );
    const shown = (unit: SearchUnit) => visible(unit) && passes(unit);
    const units = readSearchUnits(sqlite).filter(
      (unit) =>
        kinds.includes(unit.kind) && libraryIDs.includes(unit.libraryID),
    );
    const indexes = searchIndexes(kinds)
      .filter((index) => index !== "pages")
      .map((index) => {
        const state = states[index] ?? { _tag: "Ready", updating: false };
        const from = index === "items" ? cursor?.items : cursor?.units?.below;
        const through = Math.min(
          indexedThrough(sqlite, state),
          (from ?? Infinity) - 1,
        );
        const papers =
          state._tag === "Ready" && within ? new Set(within) : null;
        const inIndex = units
          .filter(
            (unit) =>
              (unit.kind === "item") === (index === "items") &&
              unit.itemID <= indexedThrough(sqlite, state) &&
              (papers?.has(unit.parentItemID) ?? true),
          )
          .sort((a, b) => b.itemID - a.itemID);
        const found =
          cursor !== undefined && cursor[index] === undefined
            ? []
            : inIndex.filter(
                (unit) => unit.itemID <= through && matches(unit) === "words",
              );
        const read = papers ? found : found.slice(0, window);
        const more = !papers && found.length > window;
        const next: SearchCursor =
          !more
            ? {}
            : index === "items"
              ? { items: read.at(-1)!.itemID }
              : {
                  units: {
                    below: read.at(-1)!.itemID,
                    top: cursor?.units?.top ?? read[0]!.itemID,
                  },
                };
        return {
          index,
          coverage: { index, state, cut: more },
          hits: read.filter(shown),
          inside: inIndex.filter(
            (unit) => shown(unit) && matches(unit) === "inside",
          ),
          room: papers ? Infinity : window - read.length,
          next,
        };
      });
    const inOrder = (found: readonly SearchUnit[]): SearchHit[] => found
      .toSorted((a, b) => {
        if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
        if (a.key !== b.key) return a.key < b.key ? -1 : 1;
        return (
          libraryIDs.indexOf(a.libraryID) - libraryIDs.indexOf(b.libraryID)
        );
      })
      .map(({ fields: _fields, pageLabel: _pageLabel, ...hit }) => hit);
    const next = indexes.reduce<SearchCursor>(
      (cursor, index) => ({ ...cursor, ...index.next }),
      {},
    );
    const last = Object.keys(next).length === 0;
    const canBeInside = [PAPER_LENGTHS, textLengths(textStart)].map((lengths) => phrasesOf(terms, lengths).positive.flat().some(({ inside }) => inside));
    return {
      hits: [
        ...inOrder(indexes.flatMap((index) => index.hits)),
        ...(last
          ? inOrder(
              indexes.flatMap(({ inside, room }) => inside.slice(0, room)),
            ).map((hit) => ({ ...hit, inside: true as const }))
          : []),
      ],
      indexes: indexes.map(({ index, coverage, inside, room }) => ({
        ...coverage,
        cut:
          coverage.cut ||
          (last
            ? inside.length > room
            : canBeInside[index === "items" ? 0 : 1]!),
      })),
      next: last ? null : next,
    };
  };
  return {
    find: (request) => Effect.sync(() => read(request)),
    findNext: (request, cursor) => Effect.sync(() => read(request, cursor)),
    namedPapers: ({ libraryID, names }) =>
      Effect.sync(() => {
        const state = states.items ?? { _tag: "Ready", updating: false };
        if (state._tag !== "Ready" || state.updating) return null;
        const typed = names.map((name) => searchTokens(searchFold(name)));
        if (typed.some((name) => name.length === 0)) return null;
        return readSearchUnits(sqlite).flatMap((unit) => {
          const words = new Set(
            searchTokens(
              searchFold(
                unit.fields.find(({ field }) => field === "creators")?.text ??
                  "",
              ),
            ),
          );
          return unit.libraryID === libraryID &&
            typed.some((name) => name.every((word) => words.has(word)))
            ? [unit.itemID]
            : [];
        });
      }),
    newestPapers: (limit) =>
      Effect.sync(() => {
        const state = states.items ?? { _tag: "Ready", updating: false };
        if (state._tag !== "Ready" || state.updating) return null;
        return (
          sqlite
            .prepare(
              `select itemID, libraryID from items
              where itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in (${CHILD_TYPES}))
                and itemID not in (select itemID from deletedItems)
              order by dateModified desc, key limit ?`,
            )
            .all(limit) as {
            itemID: number | bigint;
            libraryID: number | bigint;
          }[]
        ).map(({ itemID, libraryID }) => ({
          itemID: Number(itemID),
          libraryID: Number(libraryID),
        }));
      }),
    citations: (request) =>
      Effect.sync(() =>
        citations ? modelCitations(citations, request) : noCitations(NO_PDF_TEXT),
      ),
    marks: ({ terms, units: requested }) =>
      Effect.sync(() => {
        const phrases = phrasesByKind(terms, textStart);
        const units = new Map(
          readSearchUnits(sqlite).map((unit) => [
            `${unit.kind} ${unit.itemID} ${unit.key} ${unit.libraryID}`,
            unit,
          ]),
        );
        return requested.map(({ kind, itemID, key, libraryID }): UnitMarks => {
          const unit = units.get(`${kind} ${itemID} ${key} ${libraryID}`);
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
                        phrases(kind)
                          .positive.flat()
                          .flatMap((phrase) => [
                            ...places(field, phrase),
                            ...placesInside(field, phrase),
                          ]),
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
