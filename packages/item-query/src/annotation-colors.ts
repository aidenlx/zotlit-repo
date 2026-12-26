import type { AnnotationColors } from "@zotlit/db/item-query";

import { stringLiteral } from "./candidate-plan.ts";
import type { FilterNode } from "./filter-plan.ts";

type Node = FilterNode<never>;

function colorOf(field: Node, literal: Node): AnnotationColors | null {
  if (
    field.kind !== "property" ||
    field.subject.kind !== "binding" ||
    field.subject.name !== "value"
  )
    return null;
  const color = stringLiteral(literal);
  if (color === null) return null;
  if (field.name === "color") return { stored: [color], names: [] };
  return field.name === "colorName" ? { stored: [], names: [color] } : null;
}

/** The colors for which the test of an annotation in `annotations.filter(…)` holds. Null for a test that reads more than the color. */
export function colorsOf(test: Node): AnnotationColors | null {
  if (test.kind !== "binary") return null;
  const { left, right } = test;
  if (test.operator === "==")
    return colorOf(left, right) ?? colorOf(right, left);
  if (test.operator !== "||") return null;
  const a = colorsOf(left);
  const b = a && colorsOf(right);
  return (
    b && {
      stored: [...a.stored, ...b.stored],
      names: [...a.names, ...b.names],
    }
  );
}
