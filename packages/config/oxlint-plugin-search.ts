import type { AstNode, Rule } from "./oxlint-ast.ts";
import { constOf, definitionOf } from "./oxlint-ast.ts";

interface TextNode extends AstNode {
  readonly expression?: TextNode;
  readonly left?: TextNode;
  readonly right?: TextNode;
  readonly consequent?: TextNode;
  readonly alternate?: TextNode;
  readonly operator?: string;
  readonly expressions?: readonly unknown[];
  readonly elements?: readonly (TextNode | null)[];
}

type Context = Parameters<NonNullable<Rule["create"]>>[0];

const LOWER = new Set(["toLowerCase", "toLocaleLowerCase"]);
const KEEPS_CASE = new Set(["trim", "trimStart", "trimEnd", "normalize"]);
const COMPARE_METHODS = new Set([
  "includes",
  "indexOf",
  "lastIndexOf",
  "startsWith",
  "endsWith",
]);
const EQUALITY = new Set(["===", "!==", "==", "!="]);

function unwrap(node: TextNode | undefined): TextNode | undefined {
  let current = node;
  while (
    current?.type === "ChainExpression" ||
    current?.type === "TSNonNullExpression" ||
    current?.type === "TSAsExpression" ||
    current?.type === "ParenthesizedExpression"
  )
    current = current.expression;
  return current;
}

function methodName(node: TextNode): string | undefined {
  const callee = unwrap(node.callee);
  if (callee?.type !== "MemberExpression" || callee.computed === true)
    return undefined;
  const name = callee.property?.name;
  return typeof name === "string" ? name : undefined;
}

function receiver(node: TextNode): TextNode | undefined {
  return unwrap(unwrap(node.callee)?.object);
}

function constInit(context: Context, node: TextNode): TextNode | undefined {
  return constOf(definitionOf(context, node))?.init;
}

function isLowered(
  context: Context,
  input: TextNode | undefined,
  seen = new Set<AstNode>(),
): boolean {
  const node = unwrap(input);
  if (node === undefined || seen.has(node)) return false;
  seen.add(node);
  switch (node.type) {
    case "CallExpression": {
      const name = methodName(node);
      if (name === undefined) return false;
      if (LOWER.has(name)) return true;
      return KEEPS_CASE.has(name) && isLowered(context, receiver(node), seen);
    }
    case "Identifier":
      return isLowered(context, constInit(context, node), seen);
    case "LogicalExpression":
      return (
        isLowered(context, node.left, seen) ||
        isLowered(context, node.right, seen)
      );
    case "ConditionalExpression":
      return (
        isLowered(context, node.consequent, seen) ||
        isLowered(context, node.alternate, seen)
      );
    default:
      return false;
  }
}

function isWrittenText(
  context: Context,
  input: TextNode | null | undefined,
  seen = new Set<AstNode>(),
): boolean {
  const node = unwrap(input ?? undefined);
  if (node === undefined || seen.has(node)) return false;
  seen.add(node);
  switch (node.type) {
    case "Literal":
      return true;
    case "TemplateLiteral":
      return (node.expressions ?? []).length === 0;
    case "ArrayExpression":
      return (node.elements ?? []).every((element) =>
        isWrittenText(context, element, seen),
      );
    case "Identifier":
      return (
        node.name === "undefined" ||
        isWrittenText(context, constInit(context, node), seen)
      );
    default:
      return false;
  }
}

function isCaseTest(
  context: Context,
  lowered: TextNode | undefined,
  other: TextNode | undefined,
): boolean {
  const call = unwrap(lowered);
  const source = call?.type === "CallExpression" ? receiver(call) : undefined;
  const plain = unwrap(other);
  return (
    source !== undefined &&
    plain !== undefined &&
    LOWER.has(methodName(call!) ?? "") &&
    context.sourceCode.getText(source as never) ===
      context.sourceCode.getText(plain as never)
  );
}

function lowerComparison(
  context: Context,
  a: TextNode | undefined,
  b: TextNode | undefined,
): boolean {
  if (!isLowered(context, a) && !isLowered(context, b)) return false;
  if (isCaseTest(context, a, b) || isCaseTest(context, b, a)) return false;
  return !isWrittenText(context, a) && !isWrittenText(context, b);
}

export const noLowercaseMatch: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow a comparison (includes, indexOf, lastIndexOf, startsWith, endsWith, ===, !==, ==, !=) of a lower-cased text with a value that is not a literal.",
    },
    messages: {
      lowercaseMatch:
        "A lower case does not fold accents, so `cafe` does not find Café, `muller` Müller or `lodz` Łódź. Fold both sides of the match with searchFold from @zotlit/shared/search-fold, fold the query once, and mark a highlight with searchRanges. In an Obsidian suggester or modal, match with prepareSimpleSearch or prepareFuzzySearch from obsidian, with no lower case before it. For text that no person searches (a key, a colour, a file extension, an HTTP header), disable this line with its reason.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(input) {
        const node = input as TextNode;
        const name = methodName(node);
        if (name === undefined || !COMPARE_METHODS.has(name)) return;
        const [argument] = node.arguments ?? [];
        if (argument === undefined) return;
        if (lowerComparison(context, receiver(node), argument))
          context.report({ node: input, messageId: "lowercaseMatch" });
      },
      BinaryExpression(input) {
        const node = input as TextNode;
        if (!EQUALITY.has(node.operator ?? "")) return;
        if (lowerComparison(context, node.left, node.right))
          context.report({ node: input, messageId: "lowercaseMatch" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-search" },
  rules: { "no-lowercase-match": noLowercaseMatch },
};
