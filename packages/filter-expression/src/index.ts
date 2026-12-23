import { recover } from "./syntax-fault.ts";

export interface ExpressionSyntaxError {
  from: number;
  to: number;
  found: string | null;
  expected: readonly string[];
  opened: { from: number; to: number; closer: string } | null;
  span: { from: number; to: number } | null;
}

export interface ParseExpressionResult {
  error: ExpressionSyntaxError | null;
}

export function parseExpression(input: string): ParseExpressionResult {
  return { error: recover(input).error };
}

export {
  BINARY_OPERATORS,
  UNARY_OPERATORS,
  isIdentifierName,
  isMemberName,
  MAX_SYNTAX_TREE_DEPTH,
  parseExpressionAst,
  parsePartialExpressionAst,
  toAst,
} from "./ast.ts";
export type {
  BinaryOperator,
  ExpressionNode,
  ParseExpressionAstResult,
} from "./ast.ts";

export { topLevelParts } from "./parts.ts";

export {
  composeFilterTree,
  FILTER_GROUP_KINDS,
  filterGroup,
  foldFilterTree,
  joinComposed,
  isFilterTree,
  readFilterTree,
} from "./tree.ts";
export type {
  ComposedFilter,
  FilterGroupKind,
  FilterLeaf,
  FilterPath,
  FilterTree,
  FilterTreeFold,
} from "./tree.ts";
