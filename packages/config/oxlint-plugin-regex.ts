import type { Rule } from "./oxlint-ast.ts";

interface PatternNode {
  readonly type: string;
  readonly regex?: { readonly pattern: string; readonly flags: string };
  readonly value?: unknown;
  readonly callee?: PatternNode;
  readonly name?: unknown;
  readonly arguments?: readonly PatternNode[];
  readonly quasis?: readonly { readonly value: { readonly cooked: string } }[];
}

function hasNamedGroup(pattern: string, flags: string): boolean {
  try {
    return new RegExp(`${pattern}|`, flags).exec("")?.groups !== undefined;
  } catch {
    return false;
  }
}

function text(node: PatternNode | undefined): string | null {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type === "TemplateLiteral")
    return (node.quasis ?? []).map((quasi) => quasi.value.cooked).join("");
  return null;
}

export const untypedNamedGroup: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow a named capture group in a regex literal or a RegExp constructor.",
    },
    messages: {
      namedGroup:
        "Build a pattern with a named capture group with regex(...) from arkregex, which types its groups (policies/regex.md).",
    },
    schema: [],
  },
  create(context) {
    const constructed = (node: unknown) => {
      const call = node as PatternNode;
      if (call.callee?.type !== "Identifier" || call.callee.name !== "RegExp")
        return;
      const pattern = text(call.arguments?.[0]);
      if (pattern === null) return;
      if (hasNamedGroup(pattern, text(call.arguments?.[1]) ?? ""))
        context.report({ node: node as never, messageId: "namedGroup" });
    };
    return {
      Literal(node) {
        const { regex } = node as PatternNode;
        if (regex && hasNamedGroup(regex.pattern, regex.flags))
          context.report({ node, messageId: "namedGroup" });
      },
      NewExpression: constructed,
      CallExpression: constructed,
    };
  },
};

export default {
  meta: { name: "zotlit-regex" },
  rules: { "untyped-named-group": untypedNamedGroup },
};
