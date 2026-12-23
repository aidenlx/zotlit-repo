import type { FilterTree } from "@zotlit/filter-expression";
import type {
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

/** Adds the conditions of a search with no word. One color and the tags are true of one annotation, also when a person typed them one after the other. */
export function withConditions(
  rows: readonly FilterTree[],
  added: readonly string[],
  dataset: QueryFileDataset,
): readonly FilterTree[] {
  const parts = [...rows, ...added].map((tree) => {
    const paper =
      typeof tree === "string" ? read(tree, dataset, "paper") : null;
    return {
      tree,
      conditions:
        searchedGroup(tree, dataset) ??
        (paper && included(paper) ? [paper] : []),
    };
  });
  const conditions = parts.flatMap((part) => part.conditions);
  const colors = new Set(
    conditions
      .filter(isColor)
      .map((condition) => write(condition, dataset, "annotation")),
  );
  if (
    colors.size !== 1 ||
    conditions.every(isColor) ||
    parts.slice(rows.length).every((part) => part.conditions.length === 0)
  )
    return [...rows, ...added];
  const first = parts.find((part) => part.conditions.length > 0);
  return parts.flatMap((part) => {
    if (part.conditions.length === 0) return [part.tree];
    return part === first ? [together(conditions, dataset)] : [];
  });
}
