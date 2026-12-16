import type { DatabaseSync } from "node:sqlite";

import type { SearchGroup } from "@zotlit/shared/search-string";

export function tokenizer(sqlite: DatabaseSync): (text: string) => readonly string[] {
  const statement = sqlite.prepare("select zot_tokens(?) as tokens");
  const known = new Map<string, readonly string[]>();
  return (text) => {
    let tokens = known.get(text);
    if (tokens === undefined) {
      const { tokens: json } = statement.get(text) as { tokens: string };
      tokens = (JSON.parse(json) as [term: string, start: number, end: number][]).map(
        ([term]) => term,
      );
      known.set(text, tokens);
    }
    return tokens;
  };
}

export type OracleKind = "item" | "annotation" | "note" | "abstract";

export interface OracleUnit {
  readonly kind: OracleKind;
  readonly key: string;
  readonly libraryID: number;
  readonly itemID: number;
  readonly attachmentID: number | null;
  readonly paperID: number | null;
  readonly texts: Readonly<Record<string, string>>;
  readonly fields: readonly (readonly string[])[];
}

export function readOracleUnits(sqlite: DatabaseSync): OracleUnit[] {
  const tokens = tokenizer(sqlite);
  const unit = (
    base: Omit<OracleUnit, "fields" | "texts">,
    texts: Readonly<Record<string, string | number | null>>,
  ): OracleUnit => {
    const kept = Object.fromEntries(
      Object.entries(texts).map(([field, text]) => [field, text === null ? "" : String(text)]),
    );
    return { ...base, texts: kept, fields: Object.values(kept).map(tokens) };
  };
  const records = (
    sqlite
      .prepare(
        `select s.rowid as itemID, d.libraryID, d.key, s.title, s.shortTitle, s.creators, s.venue, s.year
          from itemIndex as s join itemIndexItems as d on d.itemID = s.rowid`,
      )
      .all() as {
      itemID: number;
      libraryID: number;
      key: string;
      title: string;
      shortTitle: string;
      creators: string;
      venue: string;
      year: string;
    }[]
  ).map(({ itemID, libraryID, key, ...texts }) =>
    unit({ kind: "item", key, libraryID, itemID, attachmentID: null, paperID: itemID }, texts),
  );
  const annotations = (
    sqlite
      .prepare(
        `select n.itemID, i.key, i.libraryID, n.parentItemID as attachmentID, a.parentItemID as paperID,
            n.text, n.comment
          from itemAnnotations as n join items as i on i.itemID = n.itemID
          left join itemAttachments as a on a.itemID = n.parentItemID`,
      )
      .all() as {
      itemID: number;
      key: string;
      libraryID: number;
      attachmentID: number;
      paperID: number | null;
      text: string | null;
      comment: string | null;
    }[]
  ).map(({ text, comment, ...annotation }) =>
    unit({ kind: "annotation", ...annotation }, { text, comment }),
  );
  const abstracts = (
    sqlite
      .prepare(
        `select i.itemID, i.key, i.libraryID, v.value as abstract
          from itemData as d join items as i on i.itemID = d.itemID
          join itemDataValues as v on v.valueID = d.valueID
          where d.fieldID = (select fieldID from fieldsCombined where fieldName = 'abstractNote')`,
      )
      .all() as { itemID: number; key: string; libraryID: number; abstract: string }[]
  ).map(({ abstract, ...item }) =>
    unit(
      { kind: "abstract", ...item, attachmentID: null, paperID: item.itemID },
      { abstract },
    ),
  );
  const notes = (
    sqlite
      .prepare(
        `select o.itemID, i.key, i.libraryID, o.parentItemID as paperID, zot_note_text(o.note) as note
          from itemNotes as o join items as i on i.itemID = o.itemID
          join itemTypesCombined as t on t.itemTypeID = i.itemTypeID
          where t.typeName = 'note' and o.parentItemID is not null`,
      )
      .all() as { itemID: number; key: string; libraryID: number; paperID: number; note: string }[]
  ).flatMap(({ note, ...child }) =>
    note === "" ? [] : [unit({ kind: "note", ...child, attachmentID: null }, { note })],
  );
  return [...records, ...annotations, ...notes, ...abstracts];
}

export const ORACLE_TERMS = 16;
export const ORACLE_PHRASE_TOKENS = 16;
export const ORACLE_PREFIX_CHARACTERS = 5;
export const ORACLE_PREFIX_OR_TERMS = 12;

interface Phrase {
  readonly tokens: readonly string[];
  readonly prefix: boolean;
}

export type UnitMatcher =
  | { readonly cut: true }
  | { readonly cut: false; readonly matches: (unit: OracleUnit) => boolean };

function holds(field: readonly string[], { tokens, prefix }: Phrase): boolean {
  for (let start = 0; start + tokens.length <= field.length; start++)
    if (
      tokens.every((token, at) =>
        prefix && at === tokens.length - 1
          ? field[start + at]!.startsWith(token)
          : field[start + at] === token,
      )
    )
      return true;
  return false;
}

export function unitMatcher(
  groups: readonly SearchGroup[],
  tokens: (text: string) => readonly string[],
): UnitMatcher {
  const terms = groups.flatMap((group, place) => group.map((term) => ({ term, group: place })));
  const read = terms.flatMap(({ term, group }, index) => {
    const own = tokens(term.text);
    return own.length === 0 ? [] : [{ term, group, index, tokens: own }];
  });
  if (read.length > ORACLE_TERMS || read.some((phrase) => phrase.tokens.length > ORACLE_PHRASE_TOKENS))
    return { cut: true };
  const last = read.findLast(({ term }) => !term.excluded);
  const grouped = [
    ...Map.groupBy(
      read.filter(({ term }) => !term.excluded),
      ({ group }) => group,
    ).values(),
  ];
  const prefixed =
    grouped.flatMap((group) => (group.length > 1 ? group : [])).length <= ORACLE_PREFIX_OR_TERMS &&
    last !== undefined &&
    last.index === terms.findLastIndex(({ term }) => !term.excluded) &&
    !last.term.quoted &&
    Array.from(last.tokens.at(-1)!).length >= ORACLE_PREFIX_CHARACTERS;
  const positive = grouped.map((group) =>
    group.map((phrase): Phrase => ({ tokens: phrase.tokens, prefix: prefixed && phrase === last })),
  );
  const excluded = read
    .filter(({ term }) => term.excluded)
    .map((phrase): Phrase => ({ tokens: phrase.tokens, prefix: false }));
  return {
    cut: false,
    matches: (unit) =>
      positive.length > 0 &&
      positive.every((group) =>
        group.some((phrase) => unit.fields.some((field) => holds(field, phrase))),
      ) &&
      !excluded.some((phrase) => unit.fields.some((field) => holds(field, phrase))),
  };
}

export type OracleDataset = "items" | "annotations" | "attachments";

const ROW_OF: Readonly<Record<OracleDataset, (unit: OracleUnit) => number | null>> = {
  items: (unit) => unit.paperID,
  annotations: (unit) => (unit.kind === "annotation" ? unit.itemID : null),
  attachments: (unit) => (unit.kind === "annotation" ? unit.attachmentID : null),
};

export function rowOf(
  dataset: OracleDataset,
  unit: OracleUnit,
  trashed: ReadonlySet<number>,
): number | null {
  if ([unit.itemID, unit.attachmentID, unit.paperID].some((id) => id !== null && trashed.has(id)))
    return null;
  return ROW_OF[dataset](unit);
}

export function readTrashed(sqlite: DatabaseSync): Set<number> {
  return new Set(
    (sqlite.prepare("select itemID from deletedItems").all() as { itemID: number }[]).map(
      (row) => row.itemID,
    ),
  );
}
