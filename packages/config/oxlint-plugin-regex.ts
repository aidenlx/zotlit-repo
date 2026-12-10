import type { Context, Rule } from "./oxlint-ast.ts";
import { definitionOf } from "./oxlint-ast.ts";
import { dynamicRegExp } from "./src/worker/regex.ts";

interface PatternNode {
  readonly type: string;
  readonly regex?: { readonly pattern: string; readonly flags: string };
  readonly value?: unknown;
  readonly callee?: PatternNode;
  readonly name?: unknown;
  readonly arguments?: readonly PatternNode[];
  readonly expressions?: readonly unknown[];
  readonly quasis?: readonly { readonly value: { readonly cooked: string } }[];
  readonly source?: PatternNode | null;
  readonly object?: PatternNode;
  readonly property?: PatternNode;
  readonly computed?: boolean;
}

const WRAPPER = "@zotlit/config/regex";

function hasCaptureGroup(pattern: string, flags: string): boolean {
  try {
    const match = dynamicRegExp(
      "the pattern of a regex literal in the linted source",
      `${pattern}|`,
      flags,
    ).exec("");
    return (match?.length ?? 0) > 1;
  } catch {
    return false;
  }
}

function literalText(node: PatternNode | undefined): string | null {
  if (node?.type === "Literal") {
    if (typeof node.value === "string") return node.value;
    if (node.regex) return node.regex.pattern;
  }
  if (node?.type === "TemplateLiteral" && node.expressions?.length === 0)
    return (node.quasis ?? []).map((quasi) => quasi.value.cooked).join("");
  return null;
}

function isMember(
  node: PatternNode | undefined,
  object: string,
  property: string,
): boolean {
  return (
    node?.type === "MemberExpression" &&
    node.computed !== true &&
    node.object?.type === "Identifier" &&
    node.object.name === object &&
    node.property?.type === "Identifier" &&
    node.property.name === property
  );
}

function isNamedOrEscaped(node: unknown): boolean {
  const hole = node as PatternNode;
  return (
    hole.type === "Identifier" ||
    (hole.type === "CallExpression" &&
      isMember(hole.callee, "RegExp", "escape"))
  );
}

function isRegExpConstructor(context: Context, node: PatternNode): boolean {
  return (
    node.callee?.type === "Identifier" &&
    node.callee.name === "RegExp" &&
    definitionOf(context, node.callee) === undefined
  );
}

export const captureGroup: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow a capturing group in a regex literal or a literal RegExp constructor.",
    },
    messages: {
      captureGroup: `This pattern has a capturing group. If code reads the group (an index, groups, a $1 replacement or a split), build the pattern with regex(...) from ${WRAPPER}, which types the group. If no code reads it, write the group as (?:...).`,
    },
    schema: [],
  },
  create(context) {
    const constructed = (node: unknown) => {
      const call = node as PatternNode;
      if (!isRegExpConstructor(context, call)) return;
      const [patternNode, flagsNode] = call.arguments ?? [];
      // the Literal visitor reports a regex literal argument
      if (patternNode?.regex) return;
      const pattern = literalText(patternNode);
      const flags = flagsNode ? literalText(flagsNode) : "";
      if (pattern === null || flags === null) return;
      if (hasCaptureGroup(pattern, flags))
        context.report({ node: node as never, messageId: "captureGroup" });
    };
    return {
      Literal(node) {
        const { regex } = node as PatternNode;
        if (regex && hasCaptureGroup(regex.pattern, regex.flags))
          context.report({ node, messageId: "captureGroup" });
      },
      NewExpression: constructed,
      CallExpression: constructed,
    };
  },
};

export const dynamicPattern: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow a RegExp constructor whose pattern or flags are not a literal.",
    },
    messages: {
      dynamicPattern: `This RegExp takes a pattern or flags that are not a literal. Build the pattern with regex(...) from ${WRAPPER}, and put a const fragment or RegExp.escape(text) in each hole of its template. Only a pattern that is dynamic on purpose (one that a user wrote, or constant data that must stay unescaped) goes through dynamicRegExp(reason, source, flags), with its reason.`,
    },
    schema: [],
  },
  create(context) {
    const constructed = (node: unknown) => {
      const call = node as PatternNode;
      if (!isRegExpConstructor(context, call)) return;
      if ((call.arguments ?? []).some((arg) => literalText(arg) === null))
        context.report({ node: node as never, messageId: "dynamicPattern" });
    };
    return { NewExpression: constructed, CallExpression: constructed };
  },
};

export const asSource: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a literal source, with named fragments or RegExp.escape(text) in its holes, in regex.as(...).",
    },
    messages: {
      asSource: `Give regex.as(...) a string literal, or a template with a named const fragment or RegExp.escape(text) in each hole. Only a pattern that is dynamic on purpose (one that a user wrote, or constant data that must stay unescaped) goes through dynamicRegExp(reason, source, flags) from ${WRAPPER}, with its reason.`,
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const call = node as PatternNode;
        if (!isMember(call.callee, "regex", "as")) return;
        const source = call.arguments?.[0];
        const literal =
          (source?.type === "Literal" && typeof source.value === "string") ||
          (source?.type === "TemplateLiteral" &&
            (source.expressions ?? []).every(isNamedOrEscaped));
        if (!literal) context.report({ node, messageId: "asSource" });
      },
    };
  },
};

export const arkregexImport: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: `Disallow an import of arkregex outside ${WRAPPER}.`,
    },
    messages: {
      arkregexImport: `Import regex from ${WRAPPER}: it wraps arkregex and accepts only a const fragment or RegExp.escape(text) in each hole of a pattern.`,
    },
    schema: [],
  },
  create(context) {
    const check = (node: unknown) => {
      const value = (node as PatternNode).source?.value;
      if (
        typeof value === "string" &&
        (value === "arkregex" || value.startsWith("arkregex/"))
      )
        context.report({ node: node as never, messageId: "arkregexImport" });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};

export default {
  meta: { name: "zotlit-regex" },
  rules: {
    "capture-group": captureGroup,
    "dynamic-pattern": dynamicPattern,
    "arkregex-import": arkregexImport,
    "as-source": asSource,
  },
};
