import type { SyntaxNode, SyntaxNodeRef, Tree } from "@lezer/common";

import type * as terms from "./generated/parser.terms.ts";
import { parser } from "./generated/parser.ts";

export { parser };

/** A name the grammar gives a node or a token. An editor compares node names through this type, so a grammar rename fails to compile in the editor. The error node of recovery is left out: the recovery shape is internal. */
export type ExpressionNodeName =
  | keyof typeof terms
  | "||"
  | "&&"
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "!"
  | "("
  | ")"
  | "["
  | "]"
  | ","
  | ".";

export interface ExpressionSyntaxNodeRef extends SyntaxNodeRef {
  readonly name: ExpressionNodeName;
  readonly node: ExpressionSyntaxNode;
}

export interface ExpressionSyntaxNode extends SyntaxNode {
  readonly name: ExpressionNodeName;
  readonly node: ExpressionSyntaxNode;
  parent: ExpressionSyntaxNode | null;
  firstChild: ExpressionSyntaxNode | null;
  lastChild: ExpressionSyntaxNode | null;
  nextSibling: ExpressionSyntaxNode | null;
  prevSibling: ExpressionSyntaxNode | null;
  getChild(type: ExpressionNodeName): ExpressionSyntaxNode | null;
  getChildren(type: ExpressionNodeName): ExpressionSyntaxNode[];
}

export interface ExpressionTree {
  readonly topNode: ExpressionSyntaxNode;
  resolveInner(pos: number, side?: -1 | 0 | 1): ExpressionSyntaxNode;
  iterate(spec: { enter(node: ExpressionSyntaxNodeRef): boolean | void }): void;
}

/** Types a tree of this grammar, such as the tree CodeMirror holds for the Filter Expression language. */
export const expressionTree = (tree: Tree): ExpressionTree =>
  tree as ExpressionTree;

export const parseExpressionTree = (input: string): ExpressionTree =>
  expressionTree(parser.parse(input));
