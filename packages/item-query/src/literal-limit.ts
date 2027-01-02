import type { ExpressionNode } from "@zotlit/filter-expression";

import {
  GLOBAL_FUNCTIONS,
  IF_FUNCTION,
  methodOf,
  parameterAt,
} from "./filter-functions.ts";
import type { FilterFailure } from "./filter-plan.ts";
import { methodsNamed } from "./filter-signatures.ts";
import type { FilterValueType } from "./filter-values.ts";

export const LITERAL_BYTES = 4096;
const encoder = new TextEncoder();

/** The condition that `path` is one of the keys, or with `except` none of them, in lists that each fit `LITERAL_BYTES`. */
export function keyFilter(
  path: string,
  keys: readonly string[],
  { except = false }: { readonly except?: boolean } = {},
): string {
  const lists: string[][] = [[]];
  let bytes = "[]".length;
  for (const key of keys) {
    const quoted = encoder.encode(key).length + '""'.length;
    const comma = lists.at(-1)!.length === 0 ? 0 : ",".length;
    if (bytes + comma + quoted > LITERAL_BYTES) {
      lists.push([key]);
      bytes = "[]".length + quoted;
    } else {
      lists.at(-1)!.push(key);
      bytes += comma + quoted;
    }
  }
  const conditions = lists.map(
    (list) => `${JSON.stringify(list)}.contains(${path})`,
  );
  const oneOf =
    conditions.length === 1 ? conditions[0]! : `(${conditions.join(" || ")})`;
  return except ? `!${oneOf}` : oneOf;
}

/** The condition that an Annotation is on a file of one of these Items, where a standalone Attachment is an Item. */
export const annotationsOfItems = (keys: readonly string[]): string =>
  `(${keyFilter("item.indexedKey", keys)} || ${keyFilter("attachment.indexedKey", keys)})`;

function ungroup(node: ExpressionNode): ExpressionNode {
  return node.type === "group" ? ungroup(node.expression) : node;
}

export function literalProblem(
  root: ExpressionNode,
  fieldType?: (name: string) => FilterValueType | undefined,
): FilterFailure | undefined {
  let problem: FilterFailure | undefined;

  function methodDefinition(subject: ExpressionNode, name: string) {
    if (subject.type === "array") return methodOf("list", name);
    if (subject.type === "identifier") {
      const type = fieldType?.(subject.name);
      if (type) return methodOf(type, name);
    }
    return methodsNamed(name)[0]?.[1];
  }

  function check(
    { from, to }: ExpressionNode,
    bytes: number,
    argument: string,
  ) {
    if (bytes > LITERAL_BYTES)
      problem ??= {
        kind: "plain",
        code: "invalid-filter",
        at: { from, to },
        reason: ["literal", argument],
      };
    return bytes;
  }

  function visit(
    node: ExpressionNode,
    label = "this expression",
  ): number | undefined {
    if (problem) return undefined;
    switch (node.type) {
      case "string":
        return check(node, encoder.encode(node.value).length, label);
      case "regexp":
        return check(node, encoder.encode(node.source).length, label);
      case "group":
        return visit(node.expression, label);
      case "array": {
        let bytes = 2 + Math.max(0, node.elements.length - 1);
        for (const element of node.elements) {
          bytes += visit(element, label) ?? 0;
          const literal = ungroup(element);
          if (literal.type === "string") bytes += 2;
          if (literal.type === "regexp") bytes += 2 + literal.flags.length;
          if (bytes > LITERAL_BYTES) break;
        }
        return check(node, bytes, label);
      }
      case "call": {
        const { callee, args } = node;
        const method = callee.type === "object-access";
        const name = method
          ? callee.property
          : callee.type === "identifier"
            ? callee.name
            : "";
        const receiverLabel = `the receiver of ${name}()`;
        const receiver = method
          ? visit(callee.object, receiverLabel)
          : visit(callee);
        if (method && receiver !== undefined)
          check(callee.object, receiver, receiverLabel);
        const definition = method
          ? methodDefinition(ungroup(callee.object), name)
          : name === "if"
            ? IF_FUNCTION
            : GLOBAL_FUNCTIONS.get(name);
        let names = 0;
        for (const [index, arg] of args.entries()) {
          const parameter = definition && parameterAt(definition, index);
          const argument = `${parameter?.name ?? `argument ${index + 1}`} of ${name}()`;
          const bytes = visit(arg, argument);
          if (bytes === undefined) continue;
          if (method && name === "named") {
            names += bytes + Number(index > 0);
            check(arg, names, argument);
          } else check(arg, bytes, argument);
        }
        const count = args[0] && ungroup(args[0]);
        if (
          method &&
          name === "repeat" &&
          receiver !== undefined &&
          count?.type === "number" &&
          Number.isInteger(count.value)
        )
          return receiver * count.value;
        return undefined;
      }
      case "binary": {
        const left = visit(node.left, label);
        const right = visit(node.right, label);
        return node.operator === "+" &&
          left !== undefined &&
          right !== undefined
          ? left + right
          : undefined;
      }
      case "unary": {
        const bytes = visit(node.operand, label);
        return bytes === undefined ? undefined : bytes + 1;
      }
      case "object-access":
        visit(node.object, label);
        return undefined;
      case "array-access":
        visit(node.object, label);
        visit(node.index, label);
        return undefined;
      case "identifier":
        return undefined;
      case "null":
      case "number":
      case "boolean":
        return node.to - node.from;
    }
  }

  visit(root);
  return problem;
}
