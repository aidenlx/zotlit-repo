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
  /** A list of names that `named` tests: `creators.named("Posner")`. */
  | "name"
  /** A short form of the language, a global function that `path` names: `hasTag("x")`. */
  | "line";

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
  | "match-tags";

export interface FilterField {
  readonly kind: FilterFieldKind;
  readonly path: string;
  readonly type: FilterValueType;
  readonly label?: string;
  readonly searchTerms?: readonly string[];
  /** The operators of the field, when they are fewer than those of its type. */
  readonly operators?: readonly FilterOperator[];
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
  | "not-within"
  | "is"
  | "is-not"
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
    "not-within",
    "contains",
    "does-not-contain",
    "contains-any",
    "contains-all",
    "is-empty",
    "is-not-empty",
  ],
  choice: ["is", "is-not"],
  number: [
    "is",
    "is-not",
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
  line: [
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
    return type ? [{ kind: `field:${path}`, path, type }] : [];
  });
}

const fieldsOf = new Map<string, readonly FilterField[]>();

/** The conditions of a dataset; with `search`, also the conditions on the unit that the search matched. */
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

/** On Annotations the row is the unit that matched, so its own fields test it. */
function matchFields(dataset: FilterDataset): FilterField[] {
  return dataset === "annotations"
    ? []
    : [
        { kind: "match-color", path: "match.colorName", type: "choice" },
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
          kind: "field:match.color",
          path: "match.color",
          type: "text",
          operators: ["is", "is-not"],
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
  fields.push({ kind: "tag-line", path: "hasTag", type: "line" });
  if (dataset !== "annotations")
    fields.push({ kind: "annotation-color", path: "hasColor", type: "line" });
  if (attachment !== null)
    fields.push(
      { kind: "attachment-title", path: `${attachment}title`, type: "text" },
      { kind: "file-type", path: `${attachment}fileType`, type: "choice" },
    );
  return fields;
}

/** The choices of a select with the value that the row holds, so that the row shows a value that the list does not have, such as a hex color. */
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

function literal(field: FilterField, value: string): string {
  if (field.type === "number" && NUMBER.test(value)) return value;
  if (field.type === "date") return `date(${JSON.stringify(value)})`;
  return JSON.stringify(value);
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

/** A test of the field with `args`, in the form that its type writes. */
function callText(
  { path, type }: FilterField,
  method: string,
  args: readonly string[],
): string {
  const list = args.map((value) => JSON.stringify(value)).join(", ");
  if (type === "line") return `${path}(${list})`;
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
    case "not-between":
    case "not-on-or-after":
    case "not-on-or-before": {
      const operator = [...NEGATIONS].find(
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
      const [from = "", to = ""] = row.values;
      return `(${path} >= ${literal(field, from)} && ${path} <= ${literal(field, to)})`;
    }
    case "within":
      return `${path}.within(${one})`;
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
  if (field.type === "name" || field.type === "line") {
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
  if (node.type === "string") return node.value;
  if (field.type === "number" && node.type === "number")
    return String(node.value);
  return null;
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
  return from === null || to === null
    ? null
    : { kind: target.kind, operator: "between", value: "", values: [from, to] };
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
        (target.type === "line") === (callee.type === "identifier")
      ) {
        const row = callRow({ field: target, method, args, negated });
        if (row) return row;
      }
    return null;
  }
  if (node.type === "binary" && negated) {
    const row = comparisonRow(node, fields);
    const operator = row && NEGATIONS.get(row.operator);
    const target = row && fields.find((entry) => entry.kind === row.kind);
    return operator && target && filterOperators(target).includes(operator)
      ? { ...row, operator }
      : null;
  }
  return node.type === "binary" ? comparisonRow(node, fields) : null;
}

/** The comparisons of a number that a row can test as their negation: `!(date.year >= 2022)` is the complement of the span, a paper with no year included. */
const NEGATIONS: ReadonlyMap<FilterOperator, FilterOperator> = new Map([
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
