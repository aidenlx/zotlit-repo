import type { FilterTree } from "@zotlit/filter-expression";
import { isOneOfKey } from "@zotlit/item-query";
import { SEARCH_KEYS } from "@zotlit/shared/search-string";
import type { SearchKey } from "@zotlit/shared/search-string";
import type {
  FilterField,
  FilterFieldKind,
  FilterOperator,
  FilterRow,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";
import {
  annotationFields,
  filterFields,
  formatFilterRow,
  formatOneAnnotation,
  parseFilterRow,
  parseOneAnnotation,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";

import type { QueryFileDataset } from "./query-file.ts";

/** What a condition on a color or a tag is about: the paper with all its annotations, the match of a word, or the one annotation of a group. */
type Subject = "paper" | "match" | "annotation";

type Kinds = Readonly<Record<Subject, FilterFieldKind>>;

const COLOR_NAME: Kinds = {
  paper: "annotation-color",
  match: "match-color",
  annotation: "color",
};
const COLOR_HEX: Kinds = {
  paper: "annotation-color",
  match: "field:match.color",
  annotation: "field:color",
};
const TAG: Kinds = {
  paper: "tag-line",
  match: "match-tags",
  annotation: "tag-line",
};

interface Condition {
  readonly kinds: Kinds;
  readonly paperOperator: FilterOperator;
  readonly values: readonly string[];
}

const COLOR_OPERATORS: Partial<Record<FilterOperator, FilterOperator>> = {
  contains: "is",
  "contains-any": "is-any-of",
  "does-not-contain": "is-not",
};
const PAPER_OPERATORS: Partial<Record<FilterOperator, FilterOperator>> = {
  is: "contains",
  "is-any-of": "contains-any",
  "is-not": "does-not-contain",
};

const included = ({ paperOperator }: Condition) =>
  paperOperator === "contains" || paperOperator === "contains-any";
const isColor = ({ kinds }: Condition) => kinds !== TAG;

const fieldsOf = (dataset: QueryFileDataset, subject: Subject) =>
  subject === "annotation"
    ? annotationFields(dataset)
    : filterFields(dataset, { search: true });

const valuesOf = ({ value, values }: FilterRow): readonly string[] =>
  values.length > 0 ? values : [value];

const KEY_FIELDS: Readonly<Record<SearchKey, readonly FilterFieldKind[]>> = {
  tag: Object.values(TAG),
  author: ["author"],
  year: ["year"],
  type: ["item-type"],
  collection: ["collection"],
  color: [...Object.values(COLOR_NAME), ...Object.values(COLOR_HEX)],
  cites: [],
  citedby: [],
};

const ONE_OF: ReadonlySet<FilterFieldKind> = new Set(
  SEARCH_KEYS.filter(isOneOfKey).flatMap((key) => KEY_FIELDS[key]),
);

const ANY_OF: Partial<Record<FilterOperator, FilterOperator>> = {
  is: "is-any-of",
  "is-any-of": "is-any-of",
  contains: "contains-any",
  "contains-any": "contains-any",
};

function eitherOf(
  tree: FilterTree,
  added: string,
  fields: readonly FilterField[],
): string | null {
  const one = typeof tree === "string" ? parseFilterRow(tree, fields) : null;
  const other = parseFilterRow(added, fields);
  if (!one || !other || one.kind !== other.kind || !ONE_OF.has(one.kind))
    return null;
  const operator = ANY_OF[one.operator];
  if (operator === undefined || operator !== ANY_OF[other.operator])
    return null;
  const values = [...new Set([...valuesOf(one), ...valuesOf(other)])];
  return formatFilterRow(
    { kind: one.kind, operator, value: "", values },
    fields,
  );
}

/** Two rows of one field that the view has are a choice of a person, so a third value stays a row of its own. */
function withValue(
  rows: readonly FilterTree[],
  added: string,
  fields: readonly FilterField[],
): readonly FilterTree[] {
  const joined = rows.flatMap((tree, at) => {
    const text = eitherOf(tree, added, fields);
    return text === null ? [] : [{ at, text }];
  });
  const [only, ...more] = joined;
  return only && more.length === 0
    ? rows.with(only.at, only.text)
    : [...rows, added];
}

function kindsOf(row: FilterRow, subject: Subject): Kinds | undefined {
  const kinds = [COLOR_NAME, COLOR_HEX, TAG].filter(
    (entry) => entry[subject] === row.kind,
  );
  if (kinds.length < 2) return kinds[0];
  const values = valuesOf(row);
  const hex = values.filter((value) => value.startsWith("#"));
  if (hex.length === 0) return COLOR_NAME;
  return hex.length === values.length ? COLOR_HEX : undefined;
}

function read(
  text: string,
  dataset: QueryFileDataset,
  subject: Subject,
): Condition | null {
  const row = parseFilterRow(text, fieldsOf(dataset, subject));
  const kinds = row && kindsOf(row, subject);
  if (!kinds) return null;
  return {
    kinds,
    paperOperator: PAPER_OPERATORS[row.operator] ?? row.operator,
    values: valuesOf(row),
  };
}

function write(
  { kinds, paperOperator, values }: Condition,
  dataset: QueryFileDataset,
  subject: Subject,
): string | null {
  const operator =
    kinds === TAG || subject === "paper"
      ? paperOperator
      : COLOR_OPERATORS[paperOperator];
  return operator === undefined
    ? null
    : formatFilterRow(
        { kind: kinds[subject], operator, value: values[0] ?? "", values },
        fieldsOf(dataset, subject),
      );
}

const unique = (rows: readonly FilterTree[]): FilterTree[] => {
  const texts = rows.map((row) => JSON.stringify(row));
  return rows.filter((_, at) => texts.indexOf(texts[at]!) === at);
};

/** The colors go first, as the engine writes them, so that a group has the same text from here and from a search. */
function together(
  conditions: readonly Condition[],
  dataset: QueryFileDataset,
): string {
  const texts = [
    ...conditions.filter(isColor),
    ...conditions.filter((condition) => !isColor(condition)),
  ].flatMap((condition) => write(condition, dataset, "annotation") ?? []);
  return formatOneAnnotation([...new Set(texts)]);
}

/** The color and tags of a group that the search field can write, or null for another group. */
function searchedGroup(
  tree: FilterTree,
  dataset: QueryFileDataset,
): readonly Condition[] | null {
  const texts = typeof tree === "string" ? parseOneAnnotation(tree) : null;
  const conditions = texts?.flatMap(
    (text) => read(text, dataset, "annotation") ?? [],
  );
  return conditions &&
    conditions.length > 1 &&
    conditions.length === texts?.length &&
    conditions.every(included) &&
    conditions.some(isColor)
    ? conditions
    : null;
}

/** The rows of a view whose search has no word. A condition on the match stops such a view (`match-without-search`), so it becomes one of the paper. A color and the conditions beside it are true of one match, so they become one group about one annotation. */
export function withoutMatch(
  rows: readonly FilterTree[],
  dataset: QueryFileDataset,
): readonly FilterTree[] {
  const parts = rows.map((tree) => ({
    tree,
    match: typeof tree === "string" ? read(tree, dataset, "match") : null,
  }));
  if (parts.every(({ match }) => match === null)) return rows;
  const matched = parts.flatMap(({ match }) =>
    match && included(match) ? [match] : [],
  );
  const joint =
    matched.length > 1 && matched.some(isColor)
      ? new Set(matched)
      : new Set<Condition>();
  return unique(
    parts.flatMap(({ tree, match }) => {
      if (!match) return [tree];
      if (!joint.has(match)) return [write(match, dataset, "paper") ?? tree];
      return match === matched[0] ? [together(matched, dataset)] : [];
    }),
  );
}

const meaning = (tree: FilterTree) =>
  JSON.stringify(
    (typeof tree === "string" && parseOneAnnotation(tree)?.toSorted()) || tree,
  );

/** The rows of a view whose search gets its first word: its colors and tags become conditions on the match, as the engine writes a text that has the words and the conditions together. The rows stay when {@link withoutMatch} does not give them back, such as a color and a tag that a person set apart. */
export function withMatch(
  rows: readonly FilterTree[],
  dataset: QueryFileDataset,
): readonly FilterTree[] {
  if (annotationFields(dataset).length === 0) return rows;
  const matched = rows.flatMap((tree): readonly FilterTree[] => {
    if (typeof tree !== "string") return [tree];
    const paper = read(tree, dataset, "paper");
    const conditions =
      searchedGroup(tree, dataset) ?? (paper === null ? [] : [paper]);
    const texts = conditions.flatMap(
      (condition) => write(condition, dataset, "match") ?? [],
    );
    return texts.length === 0 ? [tree] : texts;
  });
  const back = new Set(withoutMatch(matched, dataset).map(meaning));
  return back.symmetricDifference(new Set(rows.map(meaning))).size === 0
    ? matched
    : rows;
}

function askedBy(
  tree: FilterTree,
  dataset: QueryFileDataset,
): readonly Condition[] {
  const group = searchedGroup(tree, dataset);
  if (group || typeof tree !== "string") return group ?? [];
  const condition =
    read(tree, dataset, "paper") ?? read(tree, dataset, "match");
  return condition && included(condition) ? [condition] : [];
}

/** Null for a mix of color names and hex values, because no one row can hold both. */
function anyColor(colors: readonly Condition[]): Condition | null {
  const [first] = colors;
  return first && colors.every(({ kinds }) => kinds === first.kinds)
    ? {
        kinds: first.kinds,
        paperOperator: "contains-any",
        values: [...new Set(colors.flatMap(({ values }) => values))],
      }
    : null;
}

const differInColors = (colors: readonly Condition[]) =>
  new Set(colors.map(({ values }) => JSON.stringify(values.toSorted()))).size >
  1;

/** Adds the conditions of a typed search with the meaning of one text that has them and those of the view: a color and the tags are true of one annotation, or of one match when the search has a `word`. A typed color or tag also takes the tags of all views (`shared`), and their color when the view and the text have none. The rows of all views still apply, so a second color cannot widen them. */
export function withConditions(
  rows: readonly FilterTree[],
  added: readonly FilterTree[],
  {
    dataset,
    shared,
    word,
  }: {
    dataset: QueryFileDataset;
    shared: readonly FilterTree[];
    word: boolean;
  },
): readonly FilterTree[] {
  const fields = filterFields(dataset, { search: true });
  const joined = added.reduce(
    (view: readonly FilterTree[], tree) =>
      typeof tree === "string"
        ? withValue(view, tree, fields)
        : [...view, tree],
    rows,
  );
  const asked = (trees: readonly FilterTree[]) =>
    trees.flatMap((tree) => askedBy(tree, dataset));
  if (annotationFields(dataset).length === 0 || asked(added).length === 0)
    return joined;

  const own = asked(joined);
  const all = asked(shared);
  const fromAll =
    own.some(isColor) || differInColors(all.filter(isColor))
      ? all.filter((condition) => !isColor(condition))
      : all;
  if (word)
    return unique([
      ...joined,
      ...fromAll.flatMap(
        (condition) => write(condition, dataset, "match") ?? [],
      ),
    ]);

  const conditions = [...own, ...fromAll];
  const color = anyColor(conditions.filter(isColor));
  if (
    color === null ||
    conditions.every(isColor) ||
    differInColors(asked(rows).filter(isColor))
  )
    return joined;
  const group = together(
    [color, ...conditions.filter((condition) => !isColor(condition))],
    dataset,
  );
  const first = joined.findIndex((tree) => askedBy(tree, dataset).length > 0);
  return joined.flatMap((tree, at) => {
    if (at === first) return [group];
    return askedBy(tree, dataset).length === 0 ? [tree] : [];
  });
}
