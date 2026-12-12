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

const LOGTAPE = "@logtape/logtape";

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
    const names = new Set(["getLogger"]);
    const namespaces = new Set<string>();
    return {
      ImportDeclaration(node) {
        if (node.source.value !== LOGTAPE) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            namespaces.add(specifier.local.name);
          } else if (
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "getLogger"
          ) {
            names.add(specifier.local.name);
          }
        }
      },
      CallExpression(node) {
        const { callee } = node;
        const getLogger =
          callee.type === "Identifier"
            ? names.has(callee.name)
            : callee.type === "MemberExpression" &&
              callee.object.type === "Identifier" &&
              namespaces.has(callee.object.name) &&
              callee.property.type === "Identifier" &&
              callee.property.name === "getLogger";
        if (!getLogger) return;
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

// The position of the `global` flag in Zotero.Prefs (chrome/content/zotero/xpcom/prefs.js).
const GLOBAL_FLAG_INDEX: Readonly<Record<string, number>> = {
  get: 1,
  set: 2,
  clear: 1,
  registerObserver: 2,
};

function isPrefs(node: unknown): boolean {
  const object = node as
    | { type: "Identifier"; name: string }
    | { type: "MemberExpression"; property: { type: string; name?: string } }
    | { type: string };
  if (object.type === "Identifier" && "name" in object) {
    return object.name === "Prefs";
  }
  if (object.type !== "MemberExpression" || !("property" in object)) {
    return false;
  }
  return (
    object.property.type === "Identifier" && object.property.name === "Prefs"
  );
}

function startsWithExtensions(node: unknown): boolean {
  const arg = node as
    | { type: "Literal"; value: unknown }
    | { type: "TemplateLiteral"; quasis: { value: { raw: string } }[] }
    | { type: string }
    | undefined;
  if (arg?.type === "Literal" && "value" in arg) {
    return typeof arg.value === "string" && arg.value.startsWith("extensions.");
  }
  if (arg?.type === "TemplateLiteral" && "quasis" in arg) {
    return arg.quasis[0]?.value.raw.startsWith("extensions.") ?? false;
  }
  return false;
}

export const prefGlobalFlag: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        'Require the global flag true on a Zotero.Prefs call for an "extensions.*" key.',
    },
    messages: {
      global:
        'Pass true as the global flag of Prefs.{{method}} (argument {{position}}). Without it Zotero puts "extensions.zotero." before the key, so an "extensions.zotlit.*" pref reads undefined. In src, use the typed prefs wrapper in src/prefs/index.ts.',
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
          !isPrefs(callee.object)
        )
          return;
        const method = callee.property.name;
        const index = GLOBAL_FLAG_INDEX[method];
        if (index === undefined || !startsWithExtensions(node.arguments[0]))
          return;
        const flag = node.arguments[index];
        if (flag?.type === "Literal" && flag.value === true) return;
        context.report({
          node,
          messageId: "global",
          data: { method, position: String(index + 1) },
        });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-zotero" },
  rules: {
    "l10n-args-string": l10nArgsString,
    "logger-category": loggerCategory,
    "pref-global-flag": prefGlobalFlag,
  },
};
