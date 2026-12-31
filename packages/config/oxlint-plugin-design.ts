import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";
import postcss from "postcss";

import { regex } from "@zotlit/config/regex";

import { writingOf } from "./oxlint-package-writing.ts";

type Rule = Parameters<RuleTester["run"]>[1];
type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type Attribute = Parameters<NonNullable<Visitor["JSXAttribute"]>>[0];
type Node = NonNullable<Attribute["parent"]>;
type Context = Parameters<NonNullable<Rule["create"]>>[0];

function classFragments(node: Node | null | undefined): string[] {
  if (!node) return [];
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? [node.value] : [];
    case "JSXExpressionContainer":
      return classFragments(node.expression);
    case "TemplateLiteral":
      return [
        ...node.quasis.map((part) => part.value.cooked ?? part.value.raw),
        ...node.expressions.flatMap(classFragments),
      ];
    case "CallExpression":
      return node.arguments.flatMap(classFragments);
    case "ConditionalExpression":
      return [
        ...classFragments(node.consequent),
        ...classFragments(node.alternate),
      ];
    case "BinaryExpression":
    case "LogicalExpression":
      return [...classFragments(node.left), ...classFragments(node.right)];
    case "ArrayExpression":
      return node.elements.flatMap(classFragments);
    case "ObjectExpression":
      return node.properties.flatMap((property) =>
        property.type === "Property" ? classFragments(property.key) : [],
      );
    default:
      return [];
  }
}

const whitespace = regex("\\s+");
const physicalUtility =
  /^(?:ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|scroll-ml|scroll-mr)-/;
const physicalProperty = regex(
  "^(?:margin|padding|border)-(?:left|right)(?:-|$)|^(?:left|right)$",
);
const pxSize = regex("^([0-9.]+)px$");
const arbitraryProperty = regex("^\\[([^:\\]]+):");

function utility(token: string): string {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i++) {
    if (token[i] === "[") depth++;
    else if (token[i] === "]") depth--;
    else if (token[i] === ":" && depth === 0) start = i + 1;
  }
  return token.slice(start).replaceAll("!", "").replace(regex("^-"), "");
}

function classProblems(tokens: string[]): string[] {
  const utilities = tokens.map(utility);
  const problems = new Set<string>();
  for (const value of utilities) {
    const property = arbitraryProperty.exec(value)?.[1];
    if (
      physicalUtility.test(value) ||
      (property !== undefined && physicalProperty.test(property)) ||
      value === "text-left" ||
      value === "text-right"
    )
      problems.add("Use logical direction utilities.");
    if (value.startsWith("text-[") || value === "uppercase")
      problems.add("Use the text scale and sentence case for chrome.");
    if (value.startsWith("columns-"))
      problems.add("Use grid for the Annotation list.");
    if (value === "transition-all")
      problems.add("Name the transitioned properties.");
  }
  if (
    utilities.some((value) => value.startsWith("line-clamp-")) &&
    utilities.some(
      (value) => value === "leading-tight" || value === "leading-none",
    )
  )
    problems.add("Pair line clamps with normal leading.");
  return [...problems];
}

export function annotationCssProblems(
  source: string,
): { line: number; reason: string }[] {
  const problems: { line: number; reason: string }[] = [];
  const root = postcss.parse(source);
  root.walkAtRules("apply", (rule) => {
    for (const reason of classProblems(rule.params.split(whitespace)))
      problems.push({ line: rule.source?.start?.line ?? 1, reason });
  });
  root.walkDecls((declaration) => {
    const property = declaration.prop.toLowerCase();
    const value = declaration.value.toLowerCase().trim();
    const add = (reason: string) =>
      problems.push({ line: declaration.source?.start?.line ?? 1, reason });
    if (
      physicalProperty.test(property) ||
      (property === "text-align" && (value === "left" || value === "right"))
    )
      add("Use logical CSS direction properties");
    const size = pxSize.exec(value);
    if (
      (property === "font-size" && size && Number(size[1]) < 11) ||
      (property === "text-transform" && value === "uppercase")
    )
      add("Use the text scale and sentence case for chrome");
    if (property === "columns" || property === "column-count")
      add("Use grid for the Annotation list");
    if (
      (property === "transition" || property === "transition-property") &&
      value
        .split(",")
        .some((part) => part.trim().split(whitespace).includes("all"))
    )
      add("Name the transitioned properties");
  });
  return problems;
}

export const annotationDesign: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Keep the Annotation View's layout and type accessible.",
    },
    schema: [],
    messages: { design: "{{reason}} (Annotation View design)." },
  },
  create(context) {
    const report = (node: Node, reason: string) =>
      context.report({ node, messageId: "design", data: { reason } });
    return {
      JSXAttribute(node) {
        if (node.name.type !== "JSXIdentifier") return;
        if (node.name.name === "className") {
          const tokens = classFragments(node.value).flatMap((part) =>
            part.split(whitespace),
          );
          for (const reason of classProblems(tokens)) report(node, reason);
        }
      },
      ImportDeclaration(node) {
        if (!node.source.value.endsWith(".css")) return;
        const file = node.source.value.startsWith(".")
          ? resolve(dirname(context.filename), node.source.value)
          : createRequire(context.filename).resolve(node.source.value);
        for (const problem of annotationCssProblems(readFileSync(file, "utf8")))
          report(
            node,
            `${node.source.value}:${problem.line}: ${problem.reason}`,
          );
      },
    };
  },
};

const INTRINSIC = regex("^[a-z]");

/** The string that `node` holds: a literal, a template with no expressions, or a `const` of this file that holds one. */
function staticString(
  context: Context,
  node: Node | null | undefined,
): string | undefined {
  if (!node) return undefined;
  if (node.type === "Literal")
    return typeof node.value === "string" ? node.value : undefined;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? undefined;
  if (node.type !== "Identifier") return undefined;
  for (
    let scope = context.sourceCode.getScope(node);
    scope != null;
    scope = scope.upper!
  ) {
    const def = scope.set.get(node.name)?.defs[0];
    if (!def) continue;
    const declarator = def.node;
    return declarator.type === "VariableDeclarator" &&
      declarator.parent?.type === "VariableDeclaration" &&
      declarator.parent.kind === "const"
      ? staticString(context, declarator.init)
      : undefined;
  }
  return undefined;
}

/** The key of an object property, as written or through a `const`. */
function propertyKey(context: Context, property: Node): string | undefined {
  if (property.type !== "Property") return undefined;
  if (!property.computed && property.key.type === "Identifier")
    return property.key.name;
  return staticString(context, property.key);
}

function objectKeys(
  context: Context,
  node: Node | null | undefined,
): Map<string, Node> {
  const keys = new Map<string, Node>();
  if (node?.type === "ObjectExpression")
    for (const property of node.properties) {
      const key = propertyKey(context, property);
      if (key !== undefined && property.type === "Property")
        keys.set(key, property.value);
    }
  return keys;
}

function isIntrinsic(element: Node): boolean {
  return (
    element.type === "JSXOpeningElement" &&
    element.name.type === "JSXIdentifier" &&
    INTRINSIC.test(element.name.name)
  );
}

function memberName(callee: Node): string | undefined {
  return callee.type === "MemberExpression" &&
    callee.property.type === "Identifier"
    ? callee.property.name
    : callee.type === "Identifier"
      ? callee.name
      : undefined;
}

/** The Obsidian DOM helpers and the index of their `DomElementInfo` argument. */
const ELEMENT_INFO = new Map([
  ["createEl", 1],
  ["createSvg", 1],
  ["createDiv", 0],
  ["createSpan", 0],
]);

const ATTRIBUTE_SETTERS = new Set([
  "setAttribute",
  "setAttr",
  "toggleAttribute",
]);

/** The attribute objects of an Obsidian DOM call: its `DomElementInfo` and that object's `attr`, or the object of `setAttrs`. */
function attributeObjects(context: Context, node: Node): Map<string, Node>[] {
  if (node.type !== "CallExpression") return [];
  const name = memberName(node.callee);
  if (name === "setAttrs") return [objectKeys(context, node.arguments[0])];
  const index = name === undefined ? undefined : ELEMENT_INFO.get(name);
  if (index === undefined) return [];
  const info = objectKeys(context, node.arguments[index]);
  return [info, objectKeys(context, info.get("attr"))];
}

export const tooltipAttrs: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject a title attribute on a DOM element; Obsidian shows its tooltip from aria-label.",
    },
    schema: [],
    messages: {
      jsx: "{{insteadOfJsxTitle}} instead of a title attribute: Obsidian shows its tooltip from aria-label, and a title adds the browser's own tooltip beside it.",
      dom: "{{insteadOfDomTitle}} instead of setting a title attribute: Obsidian shows its tooltip from aria-label, and a title adds the browser's own tooltip beside it.",
    },
  },
  create(context) {
    const { insteadOfJsxTitle, insteadOfDomTitle } = writingOf(context);
    return {
      JSXAttribute(node) {
        if (
          node.name.type === "JSXIdentifier" &&
          node.name.name === "title" &&
          isIntrinsic(node.parent)
        )
          context.report({
            node,
            messageId: "jsx",
            data: { insteadOfJsxTitle },
          });
      },
      JSXSpreadAttribute(node) {
        if (
          isIntrinsic(node.parent) &&
          objectKeys(context, node.argument).has("title")
        )
          context.report({
            node,
            messageId: "jsx",
            data: { insteadOfJsxTitle },
          });
      },
      CallExpression(node) {
        const name = memberName(node.callee);
        if (
          name !== undefined &&
          ATTRIBUTE_SETTERS.has(name) &&
          node.callee.type === "MemberExpression" &&
          staticString(context, node.arguments[0])?.toLowerCase() === "title"
        )
          context.report({
            node,
            messageId: "dom",
            data: { insteadOfDomTitle },
          });
        if (attributeObjects(context, node).some((keys) => keys.has("title")))
          context.report({
            node,
            messageId: "dom",
            data: { insteadOfDomTitle },
          });
      },
    };
  },
};

/** Roles of a container: a pointer crosses its whole area, so a tooltip there opens over the content. */
const CONTAINER_ROLES = new Set([
  "application",
  "article",
  "banner",
  "complementary",
  "contentinfo",
  "document",
  "feed",
  "figure",
  "form",
  "grid",
  "group",
  "list",
  "listbox",
  "log",
  "main",
  "menu",
  "menubar",
  "navigation",
  "radiogroup",
  "region",
  "rowgroup",
  "search",
  "table",
  "tablist",
  "tabpanel",
  "toolbar",
  "tree",
  "treegrid",
]);

/** Elements that are containers when they carry no role of their own. */
const CONTAINER_TAGS = new Set([
  "article",
  "aside",
  "dl",
  "fieldset",
  "footer",
  "form",
  "header",
  "main",
  "nav",
  "ol",
  "section",
  "table",
  "ul",
]);

/** The CodeMirror facets that set attributes on the editor or on its content. */
const EDITOR_ATTRIBUTES = new Set(["contentAttributes", "editorAttributes"]);

export const containerName: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject aria-label on a container: Obsidian shows aria-label as a tooltip over the whole area.",
    },
    schema: [],
    messages: {
      container:
        "Name this container with aria-labelledby (a heading it shows, or a hidden element that holds the name): Obsidian shows aria-label as a tooltip whenever the pointer crosses it. Keep aria-label for controls.",
    },
  },
  create(context) {
    const containerRole = (role: Node | null | undefined) => {
      const value = staticString(context, role);
      return (
        value !== undefined &&
        value.split(whitespace).some((part) => CONTAINER_ROLES.has(part))
      );
    };
    return {
      JSXOpeningElement(node) {
        if (!isIntrinsic(node) || node.name.type !== "JSXIdentifier") return;
        let label: Node | undefined;
        let role: Node | null | undefined;
        let hasRole = false;
        let editable = false;
        for (const attribute of node.attributes) {
          if (attribute.type === "JSXSpreadAttribute") {
            const { argument } = attribute;
            if (
              argument.type === "CallExpression" &&
              memberName(argument.callee) === "tooltipAttrs"
            )
              label = attribute;
            const keys = objectKeys(context, argument);
            if (keys.has("aria-label")) label = attribute;
            if (keys.has("role")) {
              hasRole = true;
              role = keys.get("role");
            }
            continue;
          }
          if (attribute.name.type !== "JSXIdentifier") continue;
          const name = attribute.name.name;
          if (name === "aria-label") label = attribute;
          if (name === "role") {
            hasRole = true;
            role =
              attribute.value?.type === "JSXExpressionContainer"
                ? attribute.value.expression
                : attribute.value;
          }
          if (name === "contentEditable" || name === "contenteditable")
            editable = true;
        }
        if (!label) return;
        if (
          containerRole(role) ||
          editable ||
          (!hasRole && CONTAINER_TAGS.has(node.name.name))
        )
          context.report({ node: label, messageId: "container" });
      },
      ObjectExpression(node) {
        if (node.parent?.type === "JSXSpreadAttribute") return;
        const keys = objectKeys(context, node);
        if (keys.has("aria-label") && containerRole(keys.get("role")))
          context.report({ node, messageId: "container" });
      },
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type === "MemberExpression" &&
          memberName(callee) === "of" &&
          EDITOR_ATTRIBUTES.has(memberName(callee.object) ?? "") &&
          objectKeys(context, node.arguments[0]).has("aria-label")
        )
          context.report({ node, messageId: "container" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-design" },
  rules: {
    "annotation-view": annotationDesign,
    "tooltip-attrs": tooltipAttrs,
    "container-name": containerName,
  },
};
