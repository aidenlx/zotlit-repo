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
    "pref-global-flag": prefGlobalFlag,
  },
};
