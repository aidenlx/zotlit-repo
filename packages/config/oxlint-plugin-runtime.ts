import { isBuiltin } from "node:module";
import type { RuleTester } from "oxlint/plugins-dev";

import type { AstNode } from "./oxlint-ast.ts";
import { constOf, definitionOf, importOf } from "./oxlint-ast.ts";

type Rule = Parameters<RuleTester["run"]>[1];
type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type SourceNode = Parameters<NonNullable<Visitor["ImportExpression"]>>[0];
type Source = SourceNode["source"] | null | undefined;

function staticSource(node: Source): string | undefined {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw;
  return undefined;
}

export const noNodeBuiltin: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report an import of a Node built-in module in a file whose runtime has no Node.",
    },
    messages: { builtin: "`{{name}}` is a Node built-in module. {{message}}" },
    schema: [
      {
        type: "object",
        properties: { message: { type: "string" } },
        required: ["message"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { message } = context.options[0] as { message: string };
    const check = (source: Source) => {
      const name = staticSource(source);
      if (name !== undefined && isBuiltin(name) && source)
        context.report({
          node: source,
          messageId: "builtin",
          data: { name, message },
        });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      CallExpression: (node) => {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          node.arguments.length === 1
        )
          check(node.arguments[0] as Source);
      },
    };
  },
};

export const noDynamicModule: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a dynamic import or a require of a module that only one module may load.",
    },
    messages: { module: "`{{name}}` is loaded dynamically. {{message}}" },
    schema: [
      {
        type: "object",
        properties: {
          modules: { type: "array", items: { type: "string" } },
          message: { type: "string" },
        },
        required: ["modules", "message"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { modules, message } = context.options[0] as {
      modules: string[];
      message: string;
    };
    const check = (source: Source) => {
      const name = staticSource(source);
      if (source && name !== undefined && modules.includes(name))
        context.report({
          node: source,
          messageId: "module",
          data: { name, message },
        });
    };
    return {
      ImportExpression: (node) => check(node.source),
      CallExpression: (node) => {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          node.arguments.length === 1
        )
          check(node.arguments[0] as Source);
      },
    };
  },
};

const APP_KINDS = new Set(["isDesktopApp", "isMobileApp"]);

export const noAppKindBranch: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a read of the Obsidian app kind in a file that loads on Obsidian Mobile.",
    },
    messages: {
      appKind:
        "`Platform.{{name}}` chooses behavior by the app kind. Give the capability as a service that each host supplies (the desktop Layer or a Mobile stand-in), so the host's feature list chooses it.",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (
          !node.computed &&
          node.object.type === "Identifier" &&
          node.object.name === "Platform" &&
          node.property.type === "Identifier" &&
          APP_KINDS.has(node.property.name)
        )
          context.report({
            node,
            messageId: "appKind",
            data: { name: node.property.name },
          });
      },
    };
  },
};

type Expression = Parameters<
  NonNullable<Visitor["NewExpression"]>
>[0]["callee"];

function isImportMetaUrl(node: Expression | undefined): boolean {
  return (
    node?.type === "MemberExpression" &&
    node.object.type === "MetaProperty" &&
    node.object.meta.name === "import" &&
    node.property.type === "Identifier" &&
    node.property.name === "url"
  );
}

export const noFileUrlPathname: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report the pathname of a URL built from import.meta.url read as a file path.",
    },
    messages: {
      pathname:
        "The pathname of a file URL is not a file path on Windows (`/D:/a/...`). Use fileURLToPath(url), or join(import.meta.dirname, ...).",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        const url = node.object;
        if (
          !node.computed &&
          node.property.type === "Identifier" &&
          node.property.name === "pathname" &&
          url.type === "NewExpression" &&
          url.callee.type === "Identifier" &&
          url.callee.name === "URL" &&
          url.arguments.some((argument) =>
            isImportMetaUrl(argument as Expression),
          )
        )
          context.report({ node, messageId: "pathname" });
      },
    };
  },
};

type Context = Parameters<NonNullable<Rule["create"]>>[0];

const ROOT_MODULES: ReadonlySet<string> = new Set([
  "react-dom",
  "react-dom/client",
  "preact/compat",
  "preact/compat/client",
]);

/** The import that `node` names, through any const aliases of it. */
function importThrough(
  context: Context,
  node: AstNode,
  seen = 0,
): ReturnType<typeof importOf> {
  const definition = definitionOf(context, node);
  const alias = constOf(definition);
  return alias?.init.type === "Identifier" && seen < 8
    ? importThrough(context, alias.init, seen + 1)
    : importOf(definition);
}

function makesRoot(context: Context, call: AstNode | null | undefined) {
  if (call?.type !== "CallExpression") return false;
  const { callee } = call;
  if (callee?.type === "Identifier") {
    const imported = importThrough(context, callee);
    return (
      imported !== undefined &&
      ROOT_MODULES.has(imported.source) &&
      imported.name === "createRoot"
    );
  }
  if (
    callee?.type !== "MemberExpression" ||
    callee.computed ||
    callee.property?.type !== "Identifier" ||
    callee.property.name !== "createRoot" ||
    callee.object?.type !== "Identifier"
  )
    return false;
  const imported = importThrough(context, callee.object);
  return (
    imported !== undefined &&
    ROOT_MODULES.has(imported.source) &&
    (imported.name === "*" || imported.name === "default")
  );
}

/** Whether `root` names a const that holds a new root and that the code never renders into. */
function idleRoot(context: Context, root: AstNode | undefined) {
  if (root?.type !== "Identifier") return false;
  const made = constOf(definitionOf(context, root));
  if (!made || !makesRoot(context, made.init)) return false;
  for (
    let scope = context.sourceCode.getScope(root as never);
    scope != null;
    scope = scope.upper!
  ) {
    const variable = scope.set.get(root.name as string);
    if (variable)
      return !variable.references.some(({ identifier }) => {
        const member = (identifier as AstNode).parent;
        return (
          member?.type === "MemberExpression" &&
          member.object === identifier &&
          member.property?.type === "Identifier" &&
          member.property.name === "render"
        );
      });
  }
  return false;
}

export const noFreshRootUnmount: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report unmount() on a root that createRoot has just made and that rendered nothing.",
    },
    messages: {
      freshRoot:
        "A new root has rendered nothing, so its unmount() clears the container only under preact/compat. Keep the root that rendered the content and unmount that one, as renderInlineContent and unmountInlineContent do (packages/citations/src/obsidian/pandoc/inline-content.tsx).",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node as AstNode;
        if (
          callee?.type === "MemberExpression" &&
          !callee.computed &&
          callee.property?.type === "Identifier" &&
          callee.property.name === "unmount" &&
          (makesRoot(context, callee.object) ||
            idleRoot(context, callee.object))
        )
          context.report({ node, messageId: "freshRoot" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-runtime" },
  rules: {
    "no-node-builtin": noNodeBuiltin,
    "no-dynamic-module": noDynamicModule,
    "no-app-kind-branch": noAppKindBranch,
    "no-file-url-pathname": noFileUrlPathname,
    "no-fresh-root-unmount": noFreshRootUnmount,
  },
};
