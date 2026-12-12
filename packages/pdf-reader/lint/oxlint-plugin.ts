import { createRequire } from "node:module";
import { sep } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];

interface NamedNode {
  readonly type: string;
  readonly name?: unknown;
}

const UNSCOPED = /^(?:run(?:Promise|Fork|Callback)\w*|forkDetach)$/u;

function resolved(specifier: string, importer: string): string | null {
  try {
    return createRequire(importer).resolve(specifier).split(sep).join("/");
  } catch {
    return null;
  }
}

function nameOf(node: NamedNode | undefined): string | null {
  return node?.type === "Identifier" && typeof node.name === "string"
    ? node.name
    : null;
}

export const documentScope: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid an Effect runner or a detached fork that starts work outside the Scope of the open document.",
    },
    messages: {
      unscoped:
        "Start async work with forkIn, settleIn or joinIn on the Held.scope of the open document (src/core/internal/scheduler.ts), so a close or reload interrupts it. `Effect.{{name}}` starts it outside every document Scope. A public waiter that lives across documents belongs to DocumentLifetime (src/core/document/lifetime.ts).",
    },
    schema: [],
  },
  create(context) {
    const namespaces = new Set<string>();
    return {
      ImportDeclaration(node) {
        const { source, specifiers } = node;
        const path = resolved(source.value, context.filename);
        const module = path?.endsWith("/effect/dist/Effect.js");
        const entry = path?.endsWith("/effect/dist/index.js");
        if (!module && !entry) return;
        for (const specifier of specifiers) {
          const local = nameOf(specifier.local);
          if (!local) continue;
          if (specifier.type === "ImportSpecifier") {
            const imported = nameOf(specifier.imported);
            if (entry && imported === "Effect") namespaces.add(local);
            if (module && imported && UNSCOPED.test(imported))
              context.report({
                node: specifier,
                messageId: "unscoped",
                data: { name: imported },
              });
          } else if (module) {
            namespaces.add(local);
          }
        }
      },
      MemberExpression(node) {
        const { object, property, computed } = node;
        const namespace = nameOf(object);
        const name = nameOf(property);
        if (
          !computed &&
          namespace &&
          namespaces.has(namespace) &&
          name &&
          UNSCOPED.test(name)
        )
          context.report({ node, messageId: "unscoped", data: { name } });
      },
    };
  },
};

const pluginPrefix = /(?:^|\s)!?zt:/u;

export const zprPrefix: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a class string with the plugin's zt: prefix in the reader, which compiles only zpr: utilities.",
    },
    messages: {
      pluginPrefix:
        "Write the zpr: utility: this package's stylesheet (src/core/styles/index.css) compiles only zpr: classes, and no zt: stylesheet reads this package.",
    },
    schema: [],
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value === "string" && pluginPrefix.test(node.value))
          context.report({ node, messageId: "pluginPrefix" });
      },
      TemplateElement(node) {
        if (pluginPrefix.test(node.value.cooked ?? ""))
          context.report({ node, messageId: "pluginPrefix" });
      },
    };
  },
};

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
  meta: { name: "zotlit-reader" },
  rules: {
    "document-scope": documentScope,
    "zpr-prefix": zprPrefix,
  },
};

export default plugin;
