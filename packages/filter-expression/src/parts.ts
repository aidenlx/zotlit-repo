import type { ExpressionNode } from "./ast.ts";
import { parseExpressionAst } from "./ast.ts";

/** The text of each part of the top-level `&&`, as it is written. */
export function topLevelParts(filter: string): string[] {
  const { ast } = parseExpressionAst(filter);
  if (ast === null) return [filter];
  const parts: string[] = [];
  const visit = (node: ExpressionNode): void => {
    if (node.type === "binary" && node.operator === "&&") {
      visit(node.left);
      visit(node.right);
    } else parts.push(filter.slice(node.from, node.to));
  };
  visit(ast);
  return parts;
}
