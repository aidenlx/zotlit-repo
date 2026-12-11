import type { AstNode, Rule } from "./oxlint-ast.ts";
import { isAstNode } from "./oxlint-ast.ts";

const WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "ParenthesizedExpression",
]);

function isPreparedCall(node: AstNode): boolean {
  const { callee } = node;
  return (
    callee?.type === "MemberExpression" &&
    !callee.computed &&
    callee.property?.type === "Identifier" &&
    callee.property.name === "prepared"
  );
}

export const inlinePrepared: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require the statement of query.prepared(db) to run in the same expression, not to be kept in a binding.",
    },
    messages: {
      hoisted:
        "Run the statement where you take it: `query.prepared(db).all(params)`. `.prepared(db)` builds the query again each call, and the connection hands back the statement it compiled for that SQL text (packages/db/src/queries/_shared.ts).",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const call: unknown = node;
        if (!isAstNode(call) || !isPreparedCall(call)) return;
        let child: AstNode = call;
        let parent = call.parent;
        while (parent && WRAPPERS.has(parent.type)) {
          child = parent;
          parent = parent.parent;
        }
        if (parent?.type === "MemberExpression" && parent.object === child)
          return;
        context.report({ node, messageId: "hoisted" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-db" },
  rules: { "inline-prepared": inlinePrepared },
};
