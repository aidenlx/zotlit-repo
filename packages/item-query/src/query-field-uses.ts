import { Context } from "effect";

import type { FilterNode } from "./filter-plan.ts";
import type { ItemQueryPlan } from "./request.ts";

/** Stands for each name that is not in the field list of the dataset: a custom field, a Formula. */
export const OTHER_FIELD = "other";

/** The fields that a query filters and sorts by, as names of the field list of its dataset or {@link OTHER_FIELD}. It holds no text of the request. */
export interface QueryFieldUses {
  readonly filter: readonly string[];
  readonly sort: readonly string[];
}

export const ItemQueryFieldObserver = Context.Reference<
  (uses: QueryFieldUses) => void
>("@zotlit/item-query/ItemQueryFieldObserver", {
  defaultValue: () => () => {},
});

export function queryFieldUses({
  dataset,
  filter,
  query,
}: Pick<ItemQueryPlan, "dataset" | "filter" | "query">): QueryFieldUses {
  const listed = new Set([...dataset.names, ...dataset.sortableFields]);
  const named = (names: Iterable<string>) => [
    ...new Set(
      Iterator.from(names).map((name) =>
        listed.has(name) ? name : OTHER_FIELD,
      ),
    ),
  ];
  return {
    filter: named(filter ? fieldsRead(filter.root, listed) : []),
    sort: named(query.sort.map(({ field }) => field)),
  };
}

function* fieldsRead(
  node: FilterNode<never>,
  listed: ReadonlySet<string>,
): Generator<string, void> {
  switch (node.kind) {
    case "field":
      yield node.name;
      return;
    case "custom-field":
    case "formula":
      yield OTHER_FIELD;
      return;
    case "property": {
      const { subject } = node;
      const path =
        subject.kind === "field" ? `${subject.name}.${node.name}` : "";
      if (listed.has(path)) yield path;
      else yield* fieldsRead(subject, listed);
      return;
    }
    default:
      for (const child of operands(node)) yield* fieldsRead(child, listed);
  }
}

function operands(
  node: Exclude<
    FilterNode<never>,
    { kind: "field" | "custom-field" | "formula" | "property" }
  >,
): readonly FilterNode<never>[] {
  switch (node.kind) {
    case "literal":
    case "binding":
      return [];
    case "list":
      return node.elements;
    case "element":
      return [node.subject, node.expression, ...node.args];
    case "unary":
      return [node.operand];
    case "binary":
      return [node.left, node.right];
    case "if":
      return [
        node.condition,
        node.whenTrue,
        ...(node.whenFalse ? [node.whenFalse] : []),
      ];
    case "function":
      return node.args;
    case "method":
      return [node.subject, ...node.args];
    case "index":
      return [node.subject, node.index];
  }
}
