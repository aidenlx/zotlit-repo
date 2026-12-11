import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];

export const l10nArgsString: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require l10nArgs(id, args) or JSON.stringify for the value of setL10nArgs.",
    },
    messages: {
      object:
        'Pass l10nArgs(id, args) from src/lib/l10n.ts. Zotero writes the value to data-l10n-args without serializing it, so an object becomes "[object Object]" and Fluent plural selection stops working.',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== "MemberExpression" ||
          callee.property.type !== "Identifier" ||
          callee.property.name !== "setL10nArgs"
        )
          return;
        const [args] = node.arguments;
        if (args?.type !== "CallExpression") {
          if (args) context.report({ node: args, messageId: "object" });
          return;
        }
        const fn = args.callee;
        const serialized =
          (fn.type === "Identifier" && fn.name === "l10nArgs") ||
          (fn.type === "MemberExpression" &&
            fn.object.type === "Identifier" &&
            fn.object.name === "JSON" &&
            fn.property.type === "Identifier" &&
            fn.property.name === "stringify");
        if (!serialized) context.report({ node: args, messageId: "object" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-zotero" },
  rules: { "l10n-args-string": l10nArgsString },
};
