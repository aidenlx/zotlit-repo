import { existsSync, readFileSync } from "node:fs";
import type { TSType } from "oxc-parser";
import { parseSync } from "oxc-parser";

import type { AstNode, Context, OxcNode, Rule } from "./oxlint-ast.ts";
import { resolveSource } from "./oxlint-ast.ts";

interface AssertionNode extends AstNode {
  readonly expression: AssertionNode;
  readonly typeAnnotation: {
    readonly type: string;
    readonly typeName?: { readonly type: string; readonly name?: unknown };
  };
}

function isAssertion(node: AstNode | null | undefined): node is AssertionNode {
  return node?.type === "TSAsExpression" || node?.type === "TSTypeAssertion";
}

function isConstAssertion(node: AssertionNode): boolean {
  const { typeAnnotation } = node;
  return (
    typeAnnotation.type === "TSTypeReference" &&
    typeAnnotation.typeName?.type === "Identifier" &&
    typeAnnotation.typeName.name === "const"
  );
}

function unwrap(node: AssertionNode): AssertionNode {
  let current: AstNode = node;
  while (current.type === "ParenthesizedExpression")
    current = (current as AssertionNode).expression;
  return current as AssertionNode;
}

function isOutermost(node: AssertionNode): boolean {
  let current: AstNode = node;
  let parent = node.parent;
  while (
    parent?.type === "ParenthesizedExpression" &&
    (parent as AssertionNode).expression === current
  ) {
    current = parent;
    parent = parent.parent;
  }
  return !isAssertion(parent) || parent.expression !== current;
}

function isChain(node: AssertionNode): boolean {
  let count = 0;
  let typed = false;
  let current: AssertionNode = node;
  while (isAssertion(current)) {
    count += 1;
    typed ||= !isConstAssertion(current);
    current = unwrap(current.expression);
  }
  return count > 1 && typed;
}

export const noChainedTypeAssertions: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow chained type assertions such as `x as unknown as T`.",
    },
    messages: {
      chained:
        "A chained assertion discards the type that the compiler knows. Type the value at its source: decode it with a Schema, narrow it with a type guard, or wrap the untyped API in a typed function.",
    },
    schema: [],
  },
  create(context) {
    const check = (node: unknown) => {
      const assertion = node as AssertionNode;
      if (isOutermost(assertion) && isChain(assertion))
        context.report({ node: assertion as never, messageId: "chained" });
    };
    return { TSAsExpression: check, TSTypeAssertion: check };
  },
};

const REPORT_BUILDER = "packages/notes/src/core/template/render-report.ts";

function isReportTextAssertion(node: AssertionNode): boolean {
  const { typeAnnotation } = node;
  return (
    typeAnnotation.type === "TSTypeReference" &&
    typeAnnotation.typeName?.type === "Identifier" &&
    typeAnnotation.typeName.name === "ReportText"
  );
}

export const noReportTextCast: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Allow a cast to ReportText only in the report builder, render-report.ts.",
    },
    messages: {
      cast: "Make ReportText with a mint of render-report.ts, which names where its text comes from. A cast lets template data into the copied error report.",
    },
    schema: [],
  },
  create(context) {
    if (context.filename.split("\\").join("/").endsWith(REPORT_BUILDER))
      return {};
    const check = (node: unknown) => {
      const assertion = node as AssertionNode;
      if (isReportTextAssertion(assertion))
        context.report({ node: assertion as never, messageId: "cast" });
    };
    return { TSAsExpression: check, TSTypeAssertion: check };
  },
};

function binding(context: Context, node: OxcNode, name: string) {
  for (
    let scope = context.sourceCode.getScope(node);
    scope != null;
    scope = scope.upper!
  ) {
    const variable = scope.set.get(name);
    if (variable) return variable.defs[0]?.node;
  }
}

function staticKey(
  context: Context,
  node: OxcNode,
  seen = new Set<OxcNode>(),
): string | undefined {
  if (node.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? undefined;
  if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression")
    return staticKey(context, node.expression, seen);
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = staticKey(context, node.left, new Set(seen));
    const right = staticKey(context, node.right, seen);
    if (left !== undefined && right !== undefined) return left + right;
  }
  if (node.type !== "Identifier") return undefined;
  const declaration = binding(context, node, node.name);
  if (
    declaration?.type !== "VariableDeclarator" ||
    declaration.parent.type !== "VariableDeclaration" ||
    declaration.parent.kind !== "const" ||
    !declaration.init ||
    seen.has(declaration)
  )
    return undefined;
  seen.add(declaration);
  return staticKey(context, declaration.init, seen);
}

export const noRawRetryHeader: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Decode upstream retry headers at the HTTP boundary.",
    },
    messages: {
      raw: "Read the checked delay from decodeRetryResponse. Raw retry headers bypass the minimum wait.",
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll("\\", "/");
    if (
      file.endsWith("packages/shared/src/retry-delay.ts") ||
      file.endsWith("packages/account/src/core/refusal.ts") ||
      file.endsWith(".test.ts") ||
      file.includes("/__fixtures__/")
    )
      return {};
    const key = (node: OxcNode, computed: boolean) =>
      !computed && node.type === "Identifier"
        ? node.name
        : staticKey(context, node);
    const check = (node: OxcNode, computed: boolean) => {
      const name = key(node, computed)?.toLowerCase();
      if (name === "retry-after" || name === "backoff")
        context.report({ node, messageId: "raw" });
    };
    return {
      MemberExpression(node) {
        if (
          node.parent.type === "AssignmentExpression" &&
          node.parent.left === node &&
          node.parent.operator === "="
        )
          return;
        check(node.property, node.computed);
      },
      Property(node) {
        if (node.parent.type === "ObjectPattern")
          check(node.key, node.computed);
      },
      CallExpression(node) {
        const {
          callee,
          arguments: [first],
        } = node;
        if (
          first &&
          callee.type === "MemberExpression" &&
          key(callee.property, callee.computed) === "get"
        )
          check(first, true);
      },
    };
  },
};

function referencesDelay(
  type: OxcNode | TSType,
  lookup: (name: string, member?: string) => boolean,
): boolean {
  if (type.type === "TSUnionType" || type.type === "TSIntersectionType")
    return type.types.some((part) => referencesDelay(part, lookup));
  if (type.type === "TSParenthesizedType")
    return referencesDelay(type.typeAnnotation, lookup);
  if (type.type === "TSImportType")
    return (
      type.qualifier?.type === "Identifier" &&
      type.qualifier.name === "RetryDelay"
    );
  if (type.type !== "TSTypeReference") return false;
  const name = type.typeName;
  if (name.type === "TSQualifiedName")
    return (
      name.right.name === "RetryDelay" ||
      (name.left.type === "Identifier" &&
        lookup(name.left.name, name.right.name))
    );
  return (
    name.type === "Identifier" &&
    (name.name === "RetryDelay" || lookup(name.name))
  );
}

function exportedDelay(
  file: string,
  name: string,
  seen = new Set<string>(),
): boolean {
  if (name === "RetryDelay") return true;
  const key = `${file}#${name}`;
  if (
    !file.endsWith(".ts") ||
    file.includes("/node_modules/") ||
    seen.has(key) ||
    !existsSync(file)
  )
    return false;
  seen.add(key);
  const parsed = parseSync(file, readFileSync(file, "utf8"));
  const follow = (source: string, imported: string) =>
    exportedDelay(resolveSource(source, file), imported, seen);
  const aliases = new Set<string>();
  function local(id: string, member?: string): boolean {
    if (id === "RetryDelay") return true;
    for (const statement of parsed.module.staticImports) {
      const entry = statement.entries.find(
        (item) => item.localName.value === id,
      );
      if (entry)
        return follow(
          statement.moduleRequest.value,
          member ?? entry.importName.name ?? "default",
        );
    }
    if (aliases.has(id)) return false;
    aliases.add(id);
    for (const statement of parsed.program.body) {
      const declaration =
        statement.type === "ExportNamedDeclaration"
          ? statement.declaration
          : statement;
      if (
        declaration?.type === "TSTypeAliasDeclaration" &&
        declaration.id.name === id
      )
        return referencesDelay(declaration.typeAnnotation, local);
    }
    return false;
  }
  for (const statement of parsed.module.staticExports) {
    for (const entry of statement.entries) {
      if (entry.exportName.name !== null && entry.exportName.name !== name)
        continue;
      if (entry.moduleRequest) {
        if (follow(entry.moduleRequest.value, entry.importName.name ?? name))
          return true;
      } else if (entry.localName.name && local(entry.localName.name))
        return true;
    }
  }
  return false;
}

function isRetryDelay(
  context: Context,
  node: OxcNode,
  seen = new Set<OxcNode>(),
): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  return referencesDelay(node, (name, member) => {
    const declaration = binding(context, node, name);
    if (declaration?.type === "TSTypeAliasDeclaration")
      return isRetryDelay(context, declaration.typeAnnotation, seen);
    if (declaration?.parent?.type !== "ImportDeclaration") return false;
    const file = resolveSource(
      declaration.parent.source.value,
      context.filename,
    );
    if (declaration.type === "ImportNamespaceSpecifier" && member)
      return exportedDelay(file, member);
    if (declaration.type !== "ImportSpecifier") return false;
    const imported = declaration.imported;
    return exportedDelay(
      file,
      imported.type === "Identifier" ? imported.name : imported.value,
    );
  });
}

export const noRetryDelayCast: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Disallow casts to RetryDelay." },
    messages: {
      cast: "Decode retry delays with retryDelayMs so the product minimum applies.",
    },
    schema: [],
  },
  create(context) {
    const check = (
      node: Extract<OxcNode, { type: "TSAsExpression" | "TSTypeAssertion" }>,
    ) => {
      if (isRetryDelay(context, node.typeAnnotation))
        context.report({ node: node.typeAnnotation, messageId: "cast" });
    };
    return { TSAsExpression: check, TSTypeAssertion: check };
  },
};

export default {
  meta: { name: "zotlit-types" },
  rules: {
    "no-chained-type-assertions": noChainedTypeAssertions,
    "no-report-text-cast": noReportTextCast,
    "no-raw-retry-header": noRawRetryHeader,
    "no-retry-delay-cast": noRetryDelayCast,
  },
};
