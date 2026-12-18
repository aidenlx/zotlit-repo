import type { AstNode, Rule } from "./oxlint-ast.ts";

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
    const names = new Set(["RetryDelay"]);
    return {
      ImportSpecifier(node) {
        if (
          node.imported.type === "Identifier" &&
          node.imported.name === "RetryDelay"
        )
          names.add(node.local.name);
      },
      TSTypeReference(node) {
        const name = node.typeName;
        if (name.type === "ThisExpression") return;
        const id = name.type === "TSQualifiedName" ? name.right : name;
        if (!names.has(id.name)) return;
        let parent = node.parent;
        while (
          parent.type === "TSUnionType" ||
          parent.type === "TSIntersectionType" ||
          parent.type === "TSParenthesizedType"
        )
          parent = parent.parent;
        if (
          parent.type === "TSAsExpression" ||
          parent.type === "TSTypeAssertion"
        )
          context.report({ node, messageId: "cast" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-types" },
  rules: {
    "no-chained-type-assertions": noChainedTypeAssertions,
    "no-report-text-cast": noReportTextCast,
    "no-retry-delay-cast": noRetryDelayCast,
  },
};
