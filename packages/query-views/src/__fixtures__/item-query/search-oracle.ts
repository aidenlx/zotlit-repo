import type { DatabaseSync } from "node:sqlite";

import { searchFold } from "@zotlit/shared/search-fold";
import { isSearchGroup } from "@zotlit/shared/search-string";
import type { SearchGroup, SearchTerm } from "@zotlit/shared/search-string";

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
  readonly citationKey?: string;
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
        `select s.rowid as itemID, d.libraryID, d.key, d.citationKey, s.title, s.shortTitle, s.creators, s.venue, s.year
          from itemIndex as s join itemIndexItems as d on d.itemID = s.rowid`,
      )
      .all() as {
      itemID: number;
      libraryID: number;
      key: string;
      citationKey: string;
      title: string;
      shortTitle: string;
      creators: string;
      venue: string;
      year: string;
    }[]
  ).map(({ itemID, libraryID, key, citationKey, ...texts }) =>
    unit(
      { kind: "item", key, libraryID, itemID, attachmentID: null, paperID: itemID, citationKey },
      texts,
    ),
  );
  const annotations = (
    sqlite
      .prepare(
        `select n.itemID, i.key, i.libraryID, n.parentItemID as attachmentID, a.parentItemID as paperID,
            n.text, n.comment
          from itemAnnotations as n join items as i on i.itemID = n.itemID
          join itemAttachments as a on a.itemID = n.parentItemID
          where a.parentItemID is not null`,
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

const ORACLE_TERMS = 16;
const ORACLE_PHRASE_TOKENS = 12;
const ORACLE_PREFIX_OR_TERMS = 12;
const ORACLE_TEXT_START = 3;
const ORACLE_PAPER_INSIDE = 3;
const ORACLE_TEXT_INSIDE = 4;

interface Phrase {
  readonly forms: readonly (readonly string[])[];
  readonly prefix: (kind: OracleKind) => boolean;
  readonly inside: (kind: OracleKind) => boolean;
}

export type UnitMatcher =
  | { readonly cut: true }
  | { readonly cut: false; readonly matches: (unit: OracleUnit) => boolean };

function holds(field: readonly string[], tokens: readonly string[], prefix: boolean): boolean {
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

const inUnit = (unit: OracleUnit, { forms, prefix }: Phrase): boolean =>
  forms.some((form) => unit.fields.some((field) => holds(field, form, prefix(unit.kind))));

const insideUnit = (unit: OracleUnit, { forms, inside }: Phrase): boolean =>
  inside(unit.kind) &&
  unit.fields.some((field) => field.some((token) => token.includes(forms[0]![0]!)));

const plain = (term: SearchTerm | undefined): term is SearchTerm =>
  term !== undefined && !term.quoted && !term.excluded;

/** A word such as o'brien, whose parts the index also holds as one word. */
function joinedParts(text: string, tokens: readonly string[]): readonly string[][] {
  const parts = text.replaceAll(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").split(/['’ʼ\-‐‑]/u);
  return tokens.length > 1 && parts.length === tokens.length ? [[tokens.join("")]] : [];
}

function namedByKey(groups: readonly SearchGroup[]): (unit: OracleUnit) => boolean {
  const [term, ...others] = groups.flat();
  if (others.length > 0 || !plain(term)) return () => false;
  const typed = searchFold(term.text.replace(/^@/, ""));
  if (/^\p{sc=Latin}{0,2}$/u.test(typed)) return () => false;
  return ({ key, citationKey }) =>
    citationKey !== undefined &&
    (key === term.text.toUpperCase() || citationKey.startsWith(typed));
}

const WORD = /[\p{Alphabetic}\p{N}]/u;

const withWords = (groups: readonly SearchGroup[]): SearchGroup[] =>
  groups.flatMap((group) => {
    const kept = group.filter((term) => WORD.test(searchFold(term.text)));
    return isSearchGroup(kept) ? [kept] : [];
  });

/** The groups that a search asks for: a text such as "Tversky et al. 1974" asks for Tversky and 1974. */
export function askedGroups(
  groups: readonly SearchGroup[],
  tokens: (text: string) => readonly string[],
): SearchGroup[] {
  const wordAt = (index: number) => {
    const [term, ...others] = groups[index] ?? [];
    return plain(term) && others.length === 0 ? tokens(term.text).join(" ") : null;
  };
  const names = withWords(
    groups.filter(
      (_, index) =>
        !(
          wordAt(index) === "and" ||
          (wordAt(index) === "et" &&
            (wordAt(index + 1) === "al" ||
              index === groups.length - 1 ||
              (wordAt(index + 1) === "a" && index === groups.length - 2))) ||
          (wordAt(index) === "a" && wordAt(index - 1) === "et" && index === groups.length - 1) ||
          (wordAt(index) === "al" &&
            (wordAt(index - 1) === "et" ||
              /&\s*$/u.test(groups[index - 1]?.[0].text ?? "") ||
              groups[index]![0].text.startsWith("&")))
        ),
    ),
  );
  return names.flat().some(({ excluded }) => !excluded) ? names : withWords(groups);
}

export function unitMatcher(
  groups: readonly SearchGroup[],
  tokens: (text: string) => readonly string[],
): UnitMatcher {
  const read = groups
    .flatMap((group, place) =>
      group.map((term) => ({ term, group: place, tokens: tokens(term.text) })),
    )
    .filter((entry) => entry.tokens.length > 0);
  if (read.length > ORACLE_TERMS || read.some((phrase) => phrase.tokens.length > ORACLE_PHRASE_TOKENS))
    return { cut: true };
  const grouped = [
    ...Map.groupBy(
      read.filter(({ term }) => !term.excluded),
      ({ group }) => group,
    ).values(),
  ];
  const inOrGroups = read.filter(
    ({ term, group }) => !term.excluded && groups[group]!.length > 1,
  ).length;
  const phraseOf = (entry: (typeof read)[number]): Phrase => {
    const letters = Array.from(entry.tokens.at(-1)!).length;
    const partial = plain(entry.term) && inOrGroups <= ORACLE_PREFIX_OR_TERMS;
    return {
      forms: [entry.tokens, ...(plain(entry.term) ? joinedParts(entry.term.text, entry.tokens) : [])],
      prefix: (kind) => partial && (kind === "item" || letters >= ORACLE_TEXT_START),
      inside: (kind) =>
        partial &&
        entry.tokens.length === 1 &&
        letters >= (kind === "item" ? ORACLE_PAPER_INSIDE : ORACLE_TEXT_INSIDE),
    };
  };
  const positive = grouped.map((group) => group.map(phraseOf));
  const excluded = read.filter(({ term }) => term.excluded).map(phraseOf);
  const named = namedByKey(groups);
  return {
    cut: false,
    matches: (unit) =>
      named(unit) ||
      (positive.length > 0 &&
        positive.every((group) =>
          group.some((phrase) => inUnit(unit, phrase) || insideUnit(unit, phrase)),
        ) &&
        !excluded.some((phrase) => inUnit(unit, phrase))),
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
