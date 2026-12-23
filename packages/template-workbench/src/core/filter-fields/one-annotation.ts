import { parseExpressionAst, topLevelParts } from "@zotlit/filter-expression";

import type { FilterDataset, FilterField } from "./fields.ts";
import { filterFields } from "./fields.ts";

/** The name that `annotations.filter()` gives to the annotation that it tests. */
const ANNOTATION = "value.";

/** The tag lists of the annotation, its file and its paper, in the order that the engine writes them. Null where a row is one annotation, so a group about one has no use. */
const TAG_LISTS: Record<FilterDataset, readonly string[] | null> = {
  annotations: null,
  items: ["value.tags", "value.attachment.tags", "tags"],
  attachments: ["value.tags", "tags", "item.tags"],
};

/** The conditions that a group about one annotation offers: none where the dataset has no such group. */
export function annotationFields(dataset: FilterDataset): FilterField[] {
  const tagLists = TAG_LISTS[dataset];
  if (tagLists === null) return [];
  return filterFields("annotations").flatMap((field): FilterField[] => {
    if (field.kind === "tag-line")
      return [
        {
          ...field,
          path: `${ANNOTATION}tags`,
          tagLists,
        },
      ];
    return field.kind === "library" || field.path.includes(".")
      ? []
      : [{ ...field, path: ANNOTATION + field.path }];
  });
}

/** The path that a field of {@link annotationFields} has on the annotation itself, or null for another field. */
export const annotationPath = ({ path }: Pick<FilterField, "path">) =>
  path.startsWith(ANNOTATION) ? path.slice(ANNOTATION.length) : null;

function inAnd(condition: string): string {
  const { ast } = parseExpressionAst(condition);
  return ast?.type === "binary" && ast.operator === "||"
    ? `(${condition})`
    : condition;
}

/** The Filter Expression of a group whose conditions one annotation meets together. A search with a color and a tag writes the same text. */
export function formatOneAnnotation(conditions: readonly string[]): string {
  const test =
    conditions.length === 1
      ? conditions[0]!
      : conditions.map(inAnd).join(" && ");
  return `annotations.filter(${test}).length > 0`;
}

/** The conditions of a text that {@link formatOneAnnotation} writes, or null for another text. */
export function parseOneAnnotation(text: string): string[] | null {
  const { ast } = parseExpressionAst(text);
  if (ast?.type !== "binary" || ast.operator !== ">") return null;
  const { left, right } = ast;
  if (right.type !== "number" || right.value !== 0) return null;
  if (left.type !== "object-access" || left.property !== "length") return null;
  const { object: call } = left;
  if (call.type !== "call" || call.callee.type !== "object-access") return null;
  const { object, property } = call.callee;
  const [test, ...more] = call.args;
  return property === "filter" &&
    object.type === "identifier" &&
    object.name === "annotations" &&
    test &&
    more.length === 0
    ? topLevelParts(text.slice(test.from, test.to))
    : null;
}
