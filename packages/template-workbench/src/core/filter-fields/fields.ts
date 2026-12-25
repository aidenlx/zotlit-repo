import { parseExpressionAst } from "@zotlit/filter-expression";
import type { ExpressionNode } from "@zotlit/filter-expression";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  ITEMS,
  cellProperties,
  fieldSearchTerms,
} from "@zotlit/item-query";
import type { QueryDataset } from "@zotlit/item-query";

export type FilterDataset = "annotations" | "attachments" | "items";

const PREFIX: Record<
  FilterDataset,
  { readonly item: string; readonly attachment: string | null }
> = {
  annotations: { item: "item.", attachment: "attachment." },
  attachments: { item: "item.", attachment: "" },
  items: { item: "", attachment: null },
};

export type FilterValueType =
  | "text"
  | "list"
  | "collection"
  | "choice"
  | "number"
  | "date"
  | "boolean"
  | "name"
  | "short-form";

export type CustomFilterFieldKind = `custom:${string}`;

export type DatasetFilterFieldKind = `field:${string}`;

export type FilterFieldKind =
  | CustomFilterFieldKind
  | DatasetFilterFieldKind
  | "color"
  | "tags"
  | "comment"
  | "text"
  | "page"
  | "date-added"
  | "date-modified"
  | "item-title"
  | "creators"
  | "first-author"
  | "year"
  | "item-type"
  | "collection"
  | "library"
  | "attachment-title"
  | "file-type"
  | "author"
  | "tag-line"
  | "annotation-color"
  | "match-color"
  | "match-color-value"
  | "match-tags";

export interface FilterField {
  readonly kind: FilterFieldKind;
  readonly path: string;
  readonly type: FilterValueType;
  readonly label?: string;
  readonly searchTerms?: readonly string[];
  readonly operators?: readonly FilterOperator[];
  /** False for a field of a row that a person reads and does not choose, such as the hex value of a color that they typed in the search. */
  readonly offered?: boolean;
  /** The tag lists that a `short-form` condition tests where the language has no function for them. */
  readonly tagLists?: readonly string[];
}

export type FilterOperator =
  | "contains"
  | "does-not-contain"
  | "contains-match-case"
  | "does-not-contain-match-case"
  | "contains-any"
  | "does-not-contain-any"
  | "contains-all"
  | "within"
  | "within-any-of"
  | "not-within"
  | "is"
  | "is-any-of"
  | "is-not"
  | "not-is"
  | "is-empty"
  | "is-not-empty"
  | "before"
  | "after"
  | "on-or-before"
  | "on-or-after"
  | "is-true"
  | "is-false"
  | "between"
  | "not-between"
  | "not-on-or-after"
  | "not-on-or-before";

export interface FilterRow {
  readonly kind: FilterFieldKind;
  readonly operator: FilterOperator;
  readonly value: string;
  readonly values: readonly string[];
}

export const FILTER_OPERATORS: Record<
  FilterValueType,
  readonly FilterOperator[]
> = {
  text: [
    "contains",
    "does-not-contain",
    "contains-match-case",
    "does-not-contain-match-case",
    "is",
    "is-not",
    "is-empty",
    "is-not-empty",
  ],
  list: [
    "contains",
    "does-not-contain",
    "contains-any",
    "contains-all",
    "is-empty",
    "is-not-empty",
  ],
  collection: [
    "within",
    "within-any-of",
    "not-within",
    "contains",
    "does-not-contain",
    "contains-any",
    "contains-all",
    "is-empty",
    "is-not-empty",
  ],
  choice: ["is", "is-any-of", "is-not", "not-is"],
  number: [
    "is",
    "is-any-of",
    "is-not",
    "not-is",
    "before",
    "after",
    "on-or-before",
    "on-or-after",
    "between",
    "not-between",
    "not-on-or-after",
    "not-on-or-before",
  ],
  date: ["on-or-after", "after", "before", "on-or-before"],
  boolean: ["is-true", "is-false"],
  name: ["contains", "does-not-contain", "contains-any"],
  "short-form": [
    "contains",
    "does-not-contain",
    "contains-any",
    "does-not-contain-any",
  ],
};

export const filterOperators = (
  field: Pick<FilterField, "type" | "operators">,
): readonly FilterOperator[] => field.operators ?? FILTER_OPERATORS[field.type];

const ENGINES: Record<FilterDataset, QueryDataset> = {
  annotations: ANNOTATIONS,
  attachments: ATTACHMENTS,
  items: ITEMS,
};

const VALUE_TYPES: Readonly<Record<string, FilterValueType>> = {
  string: "text",
  list: "list",
  number: "number",
  date: "date",
  boolean: "boolean",
};

export const isDatasetFieldKind = (
  kind: FilterFieldKind,
): kind is DatasetFilterFieldKind => kind.startsWith("field:");

function conditionPaths(dataset: FilterDataset): Set<string> {
  return new Set(
    cellProperties(ENGINES[dataset]).flatMap((path) => {
      const dot = path.lastIndexOf(".");
      return dot < 0 ? [path] : [path.slice(0, dot), path];
    }),
  );
}

const PATH_OPERATORS: Partial<Record<string, readonly FilterOperator[]>> = {
  color: [...FILTER_OPERATORS.text, "is-any-of"],
};

function otherFields(
  dataset: FilterDataset,
  common: readonly FilterField[],
): FilterField[] {
  const engine = ENGINES[dataset];
  const taken = new Set(common.map((field) => field.path));
  return [...conditionPaths(dataset)].flatMap((path): FilterField[] => {
    if (taken.has(path)) return [];
    const plan = engine.planFilter(path);
    if ("kind" in plan) return [];
    const type = VALUE_TYPES[plan.root.valueType];
    const operators = PATH_OPERATORS[path];
    return type
      ? [{ kind: `field:${path}`, path, type, ...(operators && { operators }) }]
      : [];
  });
}

const fieldsOf = new Map<string, readonly FilterField[]>();

export function filterFields(
  dataset: FilterDataset,
  { search = false }: { readonly search?: boolean } = {},
): readonly FilterField[] {
  const key = `${dataset} ${search}`;
  let fields = fieldsOf.get(key);
  if (!fields) {
    const common = commonFields(dataset);
    fields = [
      ...common,
      ...(search ? matchFields(dataset) : []),
      ...otherFields(dataset, common),
    ].map((field) => ({
      ...field,
      searchTerms: fieldSearchTerms(dataset, field.path),
    }));
    fieldsOf.set(key, fields);
  }
  return fields;
}

const rowIsMatch = (dataset: FilterDataset) => dataset === "annotations";

function matchFields(dataset: FilterDataset): FilterField[] {
  return rowIsMatch(dataset)
    ? []
    : [
        {
          kind: "match-color",
          path: "match.colorName",
          type: "choice",
          operators: ["is", "is-any-of", "is-not"],
        },
        {
          kind: "match-tags",
          path: "match.tags",
          type: "list",
          operators: [
            "contains",
            "does-not-contain",
            "contains-any",
            "does-not-contain-any",
          ],
        },
        {
          kind: "match-color-value",
          path: "match.color",
          type: "text",
          offered: false,
          operators: ["is", "is-any-of", "is-not"],
        },
      ];
}

function commonFields(dataset: FilterDataset): FilterField[] {
  const { item, attachment } = PREFIX[dataset];
  const fields: FilterField[] = [];
  if (dataset === "annotations")
    fields.push(
      { kind: "color", path: "colorName", type: "choice" },
      { kind: "tags", path: "tags", type: "list" },
      { kind: "comment", path: "comment", type: "text" },
      { kind: "text", path: "text", type: "text" },
      { kind: "page", path: "pageLabel", type: "text" },
      { kind: "date-added", path: "dateAdded", type: "date" },
      { kind: "date-modified", path: "dateModified", type: "date" },
    );
  fields.push(
    { kind: "item-title", path: `${item}title`, type: "text" },
    { kind: "author", path: `${item}creators`, type: "name" },
    { kind: "creators", path: `${item}creators`, type: "list" },
    {
      kind: "first-author",
      path: `${item}firstAuthor.fullName`,
      type: "text",
    },
    { kind: "year", path: `${item}date.year`, type: "number" },
    { kind: "item-type", path: `${item}itemType`, type: "choice" },
    { kind: "collection", path: `${item}collections`, type: "collection" },
    { kind: "library", path: "library", type: "choice" },
  );
  if (dataset === "items")
    fields.push({ kind: "tags", path: "tags", type: "list" });
  fields.push({ kind: "tag-line", path: "hasTag", type: "short-form" });
  if (dataset !== "annotations")
    fields.push({
      kind: "annotation-color",
      path: "hasColor",
      type: "short-form",
    });
  if (attachment !== null)
    fields.push(
      { kind: "attachment-title", path: `${attachment}title`, type: "text" },
      { kind: "file-type", path: `${attachment}fileType`, type: "choice" },
    );
  return fields;
}

export function rowOperators(
  field: Pick<FilterField, "type" | "operators">,
  row: FilterRow,
): readonly FilterOperator[] {
  const twin = row.operator === "not-is" ? "is-not" : "not-is";
  return filterOperators(field).filter((operator) => operator !== twin);
}

export function withHeldChoice(
  choices: readonly (readonly [value: string, label: string])[],
  held: string,
): readonly (readonly [value: string, label: string])[] {
  return held === "" || choices.some(([value]) => value === held)
    ? choices
    : [...choices, [held, held]];
}

export function freshFilterRow(field: FilterField): FilterRow {
  const operator = filterOperators(field)[0]!;
  return { kind: field.kind, operator, value: "", values: [] };
}

export function withOperator(
  row: FilterRow,
  operator: FilterOperator,
): FilterRow {
  const many = (op: FilterOperator) =>
    op === "contains-any" ||
    op === "does-not-contain-any" ||
    op === "contains-all" ||
    op === "is-any-of" ||
    op === "within-any-of" ||
    op === "between" ||
    op === "not-between";
  if (many(operator) && !many(row.operator))
    return {
      ...row,
      operator,
      values: row.value === "" ? [] : [row.value],
    };
  if (!many(operator) && many(row.operator))
    return { ...row, operator, value: row.values[0] ?? "" };
  return { ...row, operator };
}

const COMPARISON: Partial<Record<FilterOperator, string>> = {
  is: "==",
  "is-not": "!=",
  before: "<",
  after: ">",
  "on-or-before": "<=",
  "on-or-after": ">=",
};

const NUMBER = /^-?\d+(?:\.\d+)?$/;

const anyOf = (tests: readonly string[]): string =>
  tests.length === 1 ? tests[0]! : `(${tests.join(" || ")})`;

function literal(field: FilterField, value: string): string {
  if (field.type === "number" && NUMBER.test(value)) return value;
  if (field.type === "date") return `date(${JSON.stringify(value)})`;
  return JSON.stringify(value);
}

function inOrder(values: readonly string[]): readonly string[] | null {
  const [from = "", to = ""] = values;
  return NUMBER.test(from) && NUMBER.test(to) && Number(from) > Number(to)
    ? [to, from]
    : null;
}

function fieldOf(
  kind: FilterFieldKind,
  fields: readonly FilterField[],
): FilterField {
  const field = fields.find((entry) => entry.kind === kind);
  if (!field) throw new Error(`Unknown filter field: ${kind}`);
  return field;
}

export function hasFilterValue(row: FilterRow): boolean {
  switch (row.operator) {
    case "is-empty":
    case "is-not-empty":
    case "is-true":
    case "is-false":
      return true;
    case "contains-any":
    case "does-not-contain-any":
    case "contains-all":
    case "is-any-of":
    case "within-any-of":
      return row.values.some((value) => value !== "");
    case "between":
    case "not-between":
      return (
        row.values.length === 2 && row.values.every((value) => value !== "")
      );
    default:
      return row.value !== "";
  }
}

const tagMethod = (args: readonly string[]) =>
  args.length === 1 ? "contains" : "containsAny";

function callText(
  { path, type, tagLists }: FilterField,
  method: string,
  args: readonly string[],
): string {
  const list = args.map((value) => JSON.stringify(value)).join(", ");
  if (tagLists)
    return anyOf(tagLists.map((tags) => `${tags}.${tagMethod(args)}(${list})`));
  if (type === "short-form") return `${path}(${list})`;
  return `${path}.${type === "name" ? "named" : method}(${list})`;
}

export function formatFilterRow(
  row: FilterRow,
  fields: readonly FilterField[],
): string | null {
  if (!hasFilterValue(row)) return null;
  const field = fieldOf(row.kind, fields);
  const { path } = field;
  const one = JSON.stringify(row.value);
  const contains = field.type === "text" ? "icontains" : "contains";
  switch (row.operator) {
    case "not-is":
    case "not-between":
    case "not-on-or-after":
    case "not-on-or-before": {
      const operator = [...COMPLEMENTS].find(
        ([, not]) => not === row.operator,
      )![0];
      const test = formatFilterRow({ ...row, operator }, fields)!;
      return test.startsWith("(") ? `!${test}` : `!(${test})`;
    }
    case "contains":
      return callText(field, contains, [row.value]);
    case "does-not-contain":
      return `!${callText(field, contains, [row.value])}`;
    case "contains-match-case":
      return `${path}.contains(${one})`;
    case "does-not-contain-match-case":
      return `!${path}.contains(${one})`;
    case "contains-any":
    case "contains-all":
      return callText(
        field,
        row.operator === "contains-any" ? "containsAny" : "containsAll",
        row.values,
      );
    case "does-not-contain-any":
      return `!${callText(field, "containsAny", row.values)}`;
    case "between": {
      const [from = "", to = ""] = inOrder(row.values) ?? row.values;
      return `(${path} >= ${literal(field, from)} && ${path} <= ${literal(field, to)})`;
    }
    case "within":
      return `${path}.within(${one})`;
    case "within-any-of":
      return anyOf(
        row.values.map((value) => `${path}.within(${JSON.stringify(value)})`),
      );
    case "is-any-of":
      return anyOf(
        row.values.map((value) => `${path} == ${literal(field, value)}`),
      );
    case "not-within":
      return `!${path}.within(${one})`;
    case "is-empty":
      return `${path}.isEmpty()`;
    case "is-not-empty":
      return `!${path}.isEmpty()`;
    case "is-true":
      return `${path} == true`;
    case "is-false":
      return `${path} == false`;
    default:
      return `${path} ${COMPARISON[row.operator]} ${literal(field, row.value)}`;
  }
}

function unwrap(node: ExpressionNode): ExpressionNode {
  return node.type === "group" ? unwrap(node.expression) : node;
}

function pathOf(node: ExpressionNode): string | null {
  if (node.type === "identifier") return node.name;
  if (node.type === "object-access") {
    const object = pathOf(node.object);
    return object === null ? null : `${object}.${node.property}`;
  }
  if (node.type === "array-access" && node.index.type === "string") {
    const object = pathOf(node.object);
    return object === null
      ? null
      : `${object}[${JSON.stringify(node.index.value)}]`;
  }
  return null;
}

function strings(nodes: readonly ExpressionNode[]): string[] | null {
  const values: string[] = [];
  for (const node of nodes) {
    if (node.type !== "string") return null;
    values.push(node.value);
  }
  return values;
}

function callRow({
  field,
  method,
  args,
  negated,
}: {
  field: FilterField;
  method: string;
  args: string[];
  negated: boolean;
}): FilterRow | null {
  const row = (operator: FilterOperator, value = "", values: string[] = []) =>
    filterOperators(field).includes(operator)
      ? { kind: field.kind, operator, value, values }
      : null;
  if (field.type === "name" || field.type === "short-form") {
    if ((field.type === "name" && method !== "named") || args.length === 0)
      return null;
    if (args.length > 1)
      return row(negated ? "does-not-contain-any" : "contains-any", "", args);
    return row(negated ? "does-not-contain" : "contains", args[0]);
  }
  switch (method) {
    case "icontains":
      return field.type === "text" && args.length === 1
        ? row(negated ? "does-not-contain" : "contains", args[0])
        : null;
    case "contains":
      if (args.length !== 1) return null;
      if (field.type === "text")
        return row(
          negated ? "does-not-contain-match-case" : "contains-match-case",
          args[0],
        );
      return row(negated ? "does-not-contain" : "contains", args[0]);
    case "within":
      return args.length === 1
        ? row(negated ? "not-within" : "within", args[0])
        : null;
    case "isEmpty":
      return args.length === 0
        ? row(negated ? "is-not-empty" : "is-empty")
        : null;
    case "containsAny":
      return args.length === 0
        ? null
        : row(negated ? "does-not-contain-any" : "contains-any", "", args);
    case "containsAll":
      return negated || args.length === 0
        ? null
        : row("contains-all", "", args);
    default:
      return null;
  }
}

function comparedValue(
  field: FilterField,
  node: ExpressionNode,
): string | null {
  if (field.type === "date") {
    if (
      node.type !== "call" ||
      node.callee.type !== "identifier" ||
      node.callee.name !== "date"
    )
      return null;
    const [value, ...rest] = strings(node.args) ?? [];
    return value !== undefined && rest.length === 0 ? value : null;
  }
  if (field.type === "number")
    return node.type === "number" ? String(node.value) : null;
  return node.type === "string" ? node.value : null;
}

function betweenRow(
  node: Extract<ExpressionNode, { type: "binary" }>,
  fields: readonly FilterField[],
): FilterRow | null {
  const low = unwrap(node.left);
  const high = unwrap(node.right);
  if (low.type !== "binary" || low.operator !== ">=") return null;
  if (high.type !== "binary" || high.operator !== "<=") return null;
  const path = pathOf(low.left);
  if (path === null || pathOf(high.left) !== path) return null;
  const target = fields.find((entry) => entry.path === path);
  if (!target || !filterOperators(target).includes("between")) return null;
  const from = comparedValue(target, low.right);
  const to = comparedValue(target, high.right);
  return from === null || to === null || inOrder([from, to]) !== null
    ? null
    : { kind: target.kind, operator: "between", value: "", values: [from, to] };
}

function orLeaves(node: ExpressionNode): ExpressionNode[] {
  const leaf = unwrap(node);
  return leaf.type === "binary" && leaf.operator === "||"
    ? [...orLeaves(leaf.left), ...orLeaves(leaf.right)]
    : [leaf];
}

function anyOfLeaf(
  node: ExpressionNode,
): { path: string; operator: FilterOperator; value: ExpressionNode } | null {
  if (node.type === "binary" && node.operator === "==") {
    const path = pathOf(node.left);
    return path === null
      ? null
      : { path, operator: "is-any-of", value: unwrap(node.right) };
  }
  if (
    node.type === "call" &&
    node.callee.type === "object-access" &&
    node.callee.property === "within" &&
    node.args.length === 1 &&
    node.args[0]!.type === "string"
  ) {
    const path = pathOf(node.callee.object);
    return path === null
      ? null
      : { path, operator: "within-any-of", value: node.args[0]! };
  }
  return null;
}

function anyOfRow(
  node: Extract<ExpressionNode, { type: "binary" }>,
  fields: readonly FilterField[],
): FilterRow | null {
  const leaves = orLeaves(node).map(anyOfLeaf);
  const [first] = leaves;
  if (!first) return null;
  const target = fields.find(
    (entry) =>
      entry.path === first.path &&
      filterOperators(entry).includes(first.operator),
  );
  if (!target) return null;
  const values: string[] = [];
  for (const leaf of leaves) {
    if (leaf?.path !== first.path || leaf.operator !== first.operator)
      return null;
    const value = comparedValue(target, leaf.value);
    if (value === null) return null;
    values.push(value);
  }
  return { kind: target.kind, operator: first.operator, value: "", values };
}

function tagListsRow(
  node: ExpressionNode,
  fields: readonly FilterField[],
  negated: boolean,
): FilterRow | null {
  const tests = orLeaves(node).map((leaf) => {
    if (leaf.type !== "call" || leaf.callee.type !== "object-access")
      return null;
    const { object, property } = leaf.callee;
    const args = strings(leaf.args);
    return args && args.length > 0 && property === tagMethod(args)
      ? { path: pathOf(object), args }
      : null;
  });
  const args = tests[0]?.args;
  const field = fields.find(
    ({ tagLists }) =>
      tagLists?.length === tests.length &&
      tests.every(
        (test, at) =>
          test?.path === tagLists[at] &&
          JSON.stringify(test?.args) === JSON.stringify(args),
      ),
  );
  return field && args
    ? callRow({ field, method: field.path, args, negated })
    : null;
}

export function parseFilterRow(
  text: string,
  fields: readonly FilterField[],
): FilterRow | null {
  const { ast } = parseExpressionAst(text);
  if (!ast) return null;
  let node = unwrap(ast);
  let negated = false;
  if (node.type === "unary" && node.operator === "!") {
    negated = true;
    node = unwrap(node.operand);
  }
  if (node.type === "call") {
    const { callee } = node;
    const args = strings(node.args);
    const path =
      callee.type === "identifier"
        ? callee.name
        : callee.type === "object-access"
          ? pathOf(callee.object)
          : null;
    if (!args || path === null) return null;
    const method = callee.type === "object-access" ? callee.property : path;
    for (const target of fields)
      if (
        target.path === path &&
        (target.type === "short-form") === (callee.type === "identifier")
      ) {
        const row = callRow({ field: target, method, args, negated });
        if (row) return row;
      }
    return null;
  }
  const tags =
    node.type === "binary" ? tagListsRow(node, fields, negated) : null;
  if (tags) return tags;
  if (node.type === "binary" && negated) {
    const row = comparisonRow(node, fields);
    const operator = row && COMPLEMENTS.get(row.operator);
    const target = row && fields.find((entry) => entry.kind === row.kind);
    return operator && target && filterOperators(target).includes(operator)
      ? { ...row, operator }
      : null;
  }
  return node.type === "binary" ? comparisonRow(node, fields) : null;
}

/** The text of each row of an "or" of one field that {@link parseFilterRow} cannot read as one row, such as a year or a span of years. Null for another text. */
export function splitOrIntoRowTexts(
  text: string,
  fields: readonly FilterField[],
): string[] | null {
  const { ast } = parseExpressionAst(text);
  if (!ast || parseFilterRow(text, fields)) return null;
  const leaves = orLeaves(ast);
  const rows = leaves.flatMap(
    ({ from, to }) => parseFilterRow(text.slice(from, to), fields) ?? [],
  );
  const texts = rows.flatMap((row) =>
    row.kind === rows[0]?.kind ? (formatFilterRow(row, fields) ?? []) : [],
  );
  return texts.length > 1 && texts.length === leaves.length ? texts : null;
}

const COMPLEMENTS: ReadonlyMap<FilterOperator, FilterOperator> = new Map([
  ["is", "not-is"],
  ["between", "not-between"],
  ["on-or-after", "not-on-or-after"],
  ["on-or-before", "not-on-or-before"],
]);

function comparisonRow(
  node: Extract<ExpressionNode, { type: "binary" }>,
  fields: readonly FilterField[],
): FilterRow | null {
  const field = (path: string | null) =>
    path === null ? undefined : fields.find((entry) => entry.path === path);
  if (node.operator === "&&") return betweenRow(node, fields);
  if (node.operator === "||") return anyOfRow(node, fields);
  const target = field(pathOf(node.left));
  if (target?.type === "boolean") {
    const value = unwrap(node.right);
    return node.operator === "==" && value.type === "boolean"
      ? {
          kind: target.kind,
          operator: value.value ? "is-true" : "is-false",
          value: "",
          values: [],
        }
      : null;
  }
  const operator = (Object.keys(COMPARISON) as FilterOperator[]).find(
    (key) => COMPARISON[key] === node.operator,
  );
  if (!target || !operator) return null;
  if (!filterOperators(target).includes(operator)) return null;
  const value = comparedValue(target, node.right);
  if (value === null) return null;
  return { kind: target.kind, operator, value, values: [] };
}
