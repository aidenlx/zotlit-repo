import type { ESTree } from "vite";
import { parseSync } from "vite";

import { isNode } from "#scope-walk";

type Operator =
  | "remove-guard"
  | "negate-condition"
  | "swap-literal"
  | "drop-call";

interface Mutant {
  readonly operator: Operator;
  readonly line: number;
  readonly column: number;
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

export type Outcome = "killed" | "error" | "timeout" | "survived";

type Node = ESTree.Node;

const EXITS = new Set([
  "ReturnStatement",
  "ThrowStatement",
  "ContinueStatement",
  "BreakStatement",
]);
const CONDITIONS = new Set([
  "IfStatement",
  "ConditionalExpression",
  "WhileStatement",
  "DoWhileStatement",
  "ForStatement",
]);
const STATIC_MODULE_NODES = new Set([
  "ImportDeclaration",
  "TSImportEqualsDeclaration",
  "ExportAllDeclaration",
  "ExportSpecifier",
]);
const KEYED = new Set([
  "Property",
  "PropertyDefinition",
  "MethodDefinition",
  "AccessorProperty",
]);

function exits(node: Node): boolean {
  if (node.type !== "BlockStatement") return EXITS.has(node.type);
  const last = node.body.at(-1);
  return last !== undefined && exits(last);
}

function isCall(node: Node): boolean {
  let value = node;
  for (;;) {
    if (value.type === "YieldExpression" && value.delegate) return true;
    if (
      (value.type === "AwaitExpression" ||
        value.type === "YieldExpression" ||
        (value.type === "UnaryExpression" && value.operator === "void")) &&
      value.argument
    )
      value = value.argument;
    else if (value.type === "ChainExpression") value = value.expression;
    else break;
  }
  return value.type === "CallExpression" && value.callee.type !== "Super";
}

function swapped(node: ESTree.Node): string | undefined {
  if (node.type !== "Literal") return undefined;
  if (typeof node.value === "boolean") return String(!node.value);
  if (typeof node.value === "number") return node.value === 0 ? "1" : "0";
  if (typeof node.value === "string")
    return node.value === "" ? '"mutant"' : '""';
  return undefined;
}

const isName = (parent: Node | undefined, key?: string) =>
  parent !== undefined &&
  ((parent.type.startsWith("TS") && key !== "expression") ||
    parent.type === "ExpressionStatement" ||
    (key === "key" &&
      KEYED.has(parent.type) &&
      !("computed" in parent && parent.computed)));

export function mutantsOf(file: string, source: string): Mutant[] {
  if (/\.d\.[cm]?ts$/u.test(file)) return [];
  const { program, errors } = parseSync(file, source, {
    preserveParens: false,
  });
  const [first] = errors;
  if (first) throw new Error(`${file} does not parse: ${first.message}`);
  const firstLine = { line: 1, start: 0 };
  const lines = Array.from(
    source.matchAll(/\r\n|[\r\n\u2028\u2029]/gu),
    (match, index) => ({
      line: index + 2,
      start: match.index + match[0].length,
    }),
  );
  const mutants: Mutant[] = [];
  const add = (operator: Operator, node: Node, replacement: string) => {
    const { line, start } =
      lines.findLast((entry) => entry.start <= node.start) ?? firstLine;
    mutants.push({
      operator,
      line,
      column: node.start - start + 1,
      start: node.start,
      end: node.end,
      replacement,
    });
  };
  function visit(node: Node, parent?: Node, key?: string) {
    if (
      ("declare" in node && node.declare) ||
      STATIC_MODULE_NODES.has(node.type) ||
      (node.type === "ExportNamedDeclaration" && node.source)
    )
      return;
    if (
      node.type === "IfStatement" &&
      !node.alternate &&
      exits(node.consequent)
    )
      add("remove-guard", node, "{}");
    if (CONDITIONS.has(node.type) && "test" in node && node.test)
      add(
        "negate-condition",
        node.test,
        `!(${source.slice(node.test.start, node.test.end)})`,
      );
    if (node.type === "ExpressionStatement" && isCall(node.expression))
      add("drop-call", node, "{}");
    const literal = isName(parent, key) ? undefined : swapped(node);
    if (literal !== undefined) add("swap-literal", node, literal);
    for (const [childKey, value] of Object.entries(node))
      for (const child of Array.isArray(value) ? value : [value])
        if (isNode(child)) visit(child, node, childKey);
  }
  visit(program);
  return mutants.sort((a, b) =>
    a.start === b.start ? b.end - a.end : a.start - b.start,
  );
}

export const applyMutant = (source: string, mutant: Mutant) =>
  source.slice(0, mutant.start) + mutant.replacement + source.slice(mutant.end);

export function outcomeOf(run: {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly failed: number | undefined;
}): Outcome {
  if (run.timedOut) return "timeout";
  if (run.exitCode === null || run.exitCode > 128) return "error";
  if (run.exitCode === 0 && run.failed === 0) return "survived";
  return run.failed !== undefined && run.failed > 0 ? "killed" : "error";
}
