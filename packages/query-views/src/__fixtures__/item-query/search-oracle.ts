import type { DatabaseSync } from "node:sqlite";

import type { SearchTerm } from "@zotlit/shared/search-string";

/** The Search Tokenizer's tokens of a text: `zot_tokens` on the connection that loaded it. */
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

export type OracleKind = "item" | "annotation" | "abstract";

export interface OracleUnit {
  readonly kind: OracleKind;
  readonly key: string;
  readonly libraryID: number;
  /** The Item of the record or the abstract, or the annotation. */
  readonly itemID: number;
  /** The attachment of an annotation. */
  readonly attachmentID: number | null;
  /** The top-level Item: the Item of a record or an abstract, the parent of the attachment of an annotation. */
  readonly paperID: number | null;
  readonly texts: Readonly<Record<string, string>>;
  readonly fields: readonly (readonly string[])[];
}

/**
 * Each search unit of the database with the tokens of its texts. The item record has the texts that
 * the item index stores (title, short title, creators, venue, year). An annotation has its text and
 * its comment, and an abstract its text.
 */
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
  return [...records, ...annotations, ...abstracts];
}

/** The most terms, and the most tokens of one term, that the indexes read; a longer search cuts the answer. */
export const ORACLE_TERMS = 16;
export const ORACLE_PHRASE_TOKENS = 16;
export const ORACLE_PREFIX_CHARACTERS = 5;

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

/**
 * The term rules of a search unit: each term is a phrase of its tokens; every term that is not
 * excluded matches in the unit; an excluded term in the unit removes the unit; the last term
 * matches as a prefix when it is not quoted, not excluded, and its last token has 5 code points or
 * more. A term with no token is not read.
 */
export function unitMatcher(
  terms: readonly SearchTerm[],
  tokens: (text: string) => readonly string[],
): UnitMatcher {
  const read = terms.flatMap((term, index) => {
    const own = tokens(term.text);
    return own.length === 0 ? [] : [{ term, index, tokens: own }];
  });
  if (read.length > ORACLE_TERMS || read.some((phrase) => phrase.tokens.length > ORACLE_PHRASE_TOKENS))
    return { cut: true };
  const last = read.at(-1);
  const prefixed =
    last !== undefined &&
    last.index === terms.length - 1 &&
    !last.term.quoted &&
    !last.term.excluded &&
    Array.from(last.tokens.at(-1)!).length >= ORACLE_PREFIX_CHARACTERS;
  const positive = read
    .filter(({ term }) => !term.excluded)
    .map((phrase): Phrase => ({ tokens: phrase.tokens, prefix: prefixed && phrase === last }));
  const excluded = read
    .filter(({ term }) => term.excluded)
    .map((phrase): Phrase => ({ tokens: phrase.tokens, prefix: false }));
  return {
    cut: false,
    matches: (unit) =>
      positive.length > 0 &&
      positive.every((phrase) => unit.fields.some((field) => holds(field, phrase))) &&
      !excluded.some((phrase) => unit.fields.some((field) => holds(field, phrase))),
  };
}

export type OracleDataset = "items" | "annotations" | "attachments";

/**
 * The row of a matched unit (rule 2): on Items the Item of the record or the abstract, or the
 * parent of the attachment of an annotation; on Annotations the annotation; on Attachments the
 * attachment of the annotation. A unit at or below an Item in the trash gives no row.
 */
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
