import type { Declaration } from "lightningcss";
import { transform } from "lightningcss";
import { createRequire } from "node:module";
import { sep } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

import {
  hostStateClasses,
  hostTreeClasses,
  isHostClass,
} from "@zotlit/config/oxlint-host-classes";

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

type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type TextNode =
  | Parameters<NonNullable<Visitor["Literal"]>>[0]
  | Parameters<NonNullable<Visitor["TemplateElement"]>>[0];

function eachText(check: (node: TextNode, text: string) => void): Visitor {
  return {
    Literal(node) {
      if (typeof node.value === "string") check(node, node.value);
    },
    TemplateElement(node) {
      check(node, node.value.cooked ?? "");
    },
  };
}

const pluginPrefix = /(?:^|\s)!?zt:/u;
const readerPrefix = /(?:^|\s)!?zpr:/u;
const bracketedVariants = /^.*[\])]:/u;

export const zprPrefix: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a class string that no stylesheet of the reader compiles: the plugin's zt: prefix, and a zpr: utility outside src/core.",
    },
    messages: {
      pluginPrefix:
        "Write the zpr: utility: this package's stylesheet (src/core/styles/index.css) compiles only zpr: classes, and no zt: stylesheet reads this package.",
      outsideCore:
        "Draw this element in src/core/chrome, with its zpr: classes there, and call it from here: Tailwind scans only src/core (@source in src/core/styles/index.css), so no stylesheet reads the classes of this folder.",
    },
    schema: [],
  },
  create(context) {
    const scanned = context.filename
      .split(sep)
      .join("/")
      .includes("/src/core/");
    return eachText((node, text) => {
      if (pluginPrefix.test(text))
        context.report({ node, messageId: "pluginPrefix" });
      if (!scanned && readerPrefix.test(text))
        context.report({ node, messageId: "outsideCore" });
    });
  },
};

/** A class in a template can end inside a bracket: the end of the text closes it, as CSS defines. */
function parseDeclaration(declaration: string): Declaration | undefined {
  let parsed: Declaration | undefined;
  transform({
    filename: "class.css",
    code: Buffer.from(`a{${declaration}`),
    errorRecovery: true,
    visitor: {
      Declaration(read) {
        parsed ??= read;
      },
    },
  });
  return parsed;
}

function* typedNodes(
  value: unknown,
): Generator<{ readonly type: unknown; readonly value?: unknown }> {
  if (typeof value !== "object" || value === null) return;
  if ("type" in value) yield value;
  for (const child of Object.values(value)) yield* typedNodes(child);
}

function isNamedColor(name: string): boolean {
  if (name.toLowerCase() === "transparent") return false;
  const parsed = parseDeclaration(`color:${name}`);
  return (
    parsed?.property === "color" &&
    typeof parsed.value === "object" &&
    parsed.value.type === "rgb"
  );
}

function holdsColor(name: string): boolean {
  const utility = name
    .replace(bracketedVariants, "")
    .replaceAll("!", "")
    .replaceAll("_", " ");
  if (!/[[(]/u.test(utility)) return false;
  return typedNodes(parseDeclaration(`--utility:${utility}`)).some(
    ({ type, value }) =>
      type === "color" ||
      type === "unresolved-color" ||
      (type === "ident" && typeof value === "string" && isNamedColor(value)),
  );
}

export const noRawColor: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a color value in the brackets of a zpr: utility: a hex color, a color function or a named color.",
    },
    messages: {
      rawColor:
        '"{{name}}" holds a color that does not follow the theme of the user. Name a role of src/core/styles/index.css, such as zpr:bg-pop or zpr:text-muted. Pass a color of the user\'s data, such as a highlight, as a custom property, and read it with zpr:bg-(--zpr-mark-color).',
    },
    schema: [],
  },
  create(context) {
    return eachText((node, text) => {
      for (const name of text.split(/\s+/u))
        if (readerPrefix.test(name) && holdsColor(name))
          context.report({ node, messageId: "rawColor", data: { name } });
    });
  },
};

interface TreeNode {
  readonly type: string;
  readonly parent?: TreeNode | null;
  readonly name?: unknown;
  readonly callee?: NamedNode;
  readonly left?: TreeNode & { readonly property?: NamedNode };
}

const classListCalls = new Set(["cx", "cva"]);

function isClassList(node: TreeNode): boolean {
  for (let at = node.parent; at; at = at.parent) {
    if (at.type === "JSXAttribute")
      return (at.name as NamedNode).name === "className";
    if (at.type === "AssignmentExpression")
      return nameOf(at.left?.property) === "className";
    if (at.type === "CallExpression")
      return classListCalls.has(nameOf(at.callee) ?? "");
  }
  return false;
}

const wrappers = "/src/core/chrome/native/";
const pdfjsClass = "pdfViewer";

export const classToken: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a class of the reader's core that no stylesheet of the reader has: each class is a zpr: utility or a zpr- class, and a wrapper of src/core/chrome/native also writes the classes of Obsidian.",
    },
    messages: {
      noStyle:
        '"{{name}}" has no style in the reader. Write a utility with its prefix, such as zpr:flex. For the look of an element of Obsidian, use or add a wrapper in src/core/chrome/native.',
    },
    schema: [],
  },
  create(context) {
    const isWrapper = context.filename.split(sep).join("/").includes(wrappers);
    const isKnown = (name: string) =>
      /^!?zpr[:-]/u.test(name) ||
      name === pdfjsClass ||
      (isWrapper &&
        (isHostClass(name) ||
          hostStateClasses.has(name) ||
          hostTreeClasses.has(name)));
    return eachText((node, text) => {
      if (!readerPrefix.test(text) && !isClassList(node)) return;
      for (const name of text.split(/\s+/u))
        if (name !== "" && !isKnown(name))
          context.report({ node, messageId: "noStyle", data: { name } });
    });
  },
};

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
  meta: { name: "zotlit-reader" },
  rules: {
    "class-token": classToken,
    "document-scope": documentScope,
    "no-raw-color": noRawColor,
    "zpr-prefix": zprPrefix,
  },
};

export default plugin;
