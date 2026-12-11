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

const CATEGORY_ROOT = ["zotlit", "zotero"];

export const loggerCategory: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        'Require a getLogger category that is an array literal under ["zotlit", "zotero"].',
    },
    messages: {
      category:
        'Name the category as an array literal under the Companion\'s root: getLogger(["zotlit", "zotero", "<module>"]). The sink that setupLogging() in src/lib/logger.ts configures takes the records under that root.',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "Identifier" || callee.name !== "getLogger") return;
        const [category] = node.arguments;
        const rooted =
          category?.type === "ArrayExpression" &&
          CATEGORY_ROOT.every((segment, index) => {
            const element = category.elements[index];
            return element?.type === "Literal" && element.value === segment;
          });
        if (!rooted) context.report({ node, messageId: "category" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-zotero" },
  rules: {
    "l10n-args-string": l10nArgsString,
    "logger-category": loggerCategory,
  },
};
