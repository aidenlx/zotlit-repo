import type { RuleTester } from "oxlint/plugins-dev";

import type { AstNode } from "./oxlint-ast.ts";
import { constOf, definitionOf, importOf, isAstNode } from "./oxlint-ast.ts";
import {
  isObsidianClass,
  widgetPrefixes,
  wordClasses,
} from "./oxlint-host-classes.ts";
import { writingOf } from "./oxlint-package-writing.ts";
import { rawInset, rawInsetMessage } from "./raw-inset.ts";

type Rule = Parameters<RuleTester["run"]>[1];
type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type Node =
  | Parameters<NonNullable<Visitor["Literal"]>>[0]
  | Parameters<NonNullable<Visitor["TemplateElement"]>>[0];

const classListCalls = new Set(["cn", "cva"]);

function inClassList(node: Node): boolean {
  for (let at: Node["parent"] | null = node.parent; at; at = at.parent) {
    if (
      at.type === "JSXAttribute" &&
      at.name.type === "JSXIdentifier" &&
      at.name.name === "className"
    )
      return true;
    if (
      at.type === "CallExpression" &&
      at.callee.type === "Identifier" &&
      classListCalls.has(at.callee.name)
    )
      return true;
  }
  return false;
}

export const noObsidianClass: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Reach Obsidian's control classes through @zotlit/obsidian-kit/components/obsidian.",
    },
    messages: {
      obsidianClass:
        'Draw "{{name}}" with {{utilities}} over Obsidian\'s variables{{orWrapper}} ({{controlGuide}}).',
    },
    schema: [],
  },
  create(context) {
    const { utilities, wrapperFolder, controlGuide } = writingOf(context);
    const orWrapper = wrapperFolder
      ? `, or use the wrapper in ${wrapperFolder}`
      : "";
    const check = (node: Node, text: string) => {
      for (const name of text.split(/\s+/))
        if (
          isObsidianClass(name) ||
          ((wordClasses.has(name) ||
            widgetPrefixes.some((prefix) => name.startsWith(prefix))) &&
            inClassList(node))
        )
          context.report({
            node,
            messageId: "obsidianClass",
            data: { name, utilities, orWrapper, controlGuide },
          });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
};

const classListCallees = new Set(["cn", "cva", "cx"]);

const zotlitClass = /(?:^|\s)zt:\S/;

function insideClassCall(node: Node): boolean {
  let child: Node["parent"] | Node = node;
  for (let at: Node["parent"] | null = node.parent; at; at = at.parent) {
    if (
      at.type === "JSXAttribute" &&
      at.name.type === "JSXIdentifier" &&
      at.name.name === "className"
    )
      return true;
    if (
      at.type === "CallExpression" &&
      at.callee !== child &&
      at.callee.type === "Identifier" &&
      classListCallees.has(at.callee.name)
    )
      return true;
    child = at;
  }
  return false;
}

export const classInCn: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep zt: class strings inside cn(…) or cva(…), where the class lint reads them.",
    },
    messages: {
      classOutsideCn:
        "The class lint reads class strings only inside cn(…) and cva(…); wrap the class string in cn(…) or declare it with cva(…) (see the obsidian-css skill).",
    },
    schema: [],
  },
  create(context) {
    const check = (node: Node, text: string) => {
      if (zotlitClass.test(text) && !insideClassCall(node))
        context.report({ node, messageId: "classOutsideCn" });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
};

const ancestorHasVariant =
  /(?:^|:)(?:(?:not-)?(?:group|peer)-(?:not-)?has-\S*:\S|(?:not-)?in-\[[^\]]*:has\(|(?:not-)?has-\S*:\*{1,2}:)/;

export const noAncestorHasVariant: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow the group-has-*, peer-has-*, group-not-has-*, not-group-has-* and in-[…:has()] variants and has-* with *:, which compile to :has() before a combinator with no class on its right.",
    },
    messages: {
      ancestorHas:
        '"{{name}}" compiles to ":has()" before a combinator with no class on its right, and Chromium then restyles the whole page after each insert. {{insteadOfAncestorHas}} (policies/has-selectors.md).',
    },
    schema: [],
  },
  create(context) {
    const { insteadOfAncestorHas } = writingOf(context);
    const check = (node: Node, text: string) => {
      for (const name of text.split(/\s+/))
        if (ancestorHasVariant.test(name))
          context.report({
            node,
            messageId: "ancestorHas",
            data: { name, insteadOfAncestorHas },
          });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
};

function hasArguments(name: string): string[] {
  const found: string[] = [];
  for (const [open, close, opener] of [
    ["has-[", "]", "["],
    [":has(", ")", "("],
  ] as const) {
    let from = name.indexOf(open);
    while (from !== -1) {
      let depth = 1;
      let at = from + open.length;
      for (; at < name.length && depth > 0; at++)
        if (name[at] === opener) depth++;
        else if (name[at] === close) depth--;
      found.push(name.slice(from + open.length, at - 1));
      from = name.indexOf(open, at);
    }
  }
  return found;
}

const openArgument = /\[|:not\(|\*|(?:^|[_>~+,]|:(?:is|where)\()[a-z]/;

export const noOpenHasArgument: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow an attribute, :not(), * or an element name inside a :has() of a class name.",
    },
    messages: {
      openArgument:
        '"{{name}}" puts an attribute, ":not()", "*" or an element name inside ":has()", so each insert of a matching element, any element for the first three, makes Chromium walk its ancestors and scan the subtree of each ":has()" anchor. Use classes, ids and state pseudo-classes such as :checked inside ":has()", or set a data attribute from the code that owns the state and {{insteadOfHasAttribute}} (policies/has-selectors.md).',
    },
    schema: [],
  },
  create(context) {
    const { insteadOfHasAttribute } = writingOf(context);
    const check = (node: Node, text: string) => {
      for (const name of text.split(/\s+/))
        if (
          /(?:^|:)(?:not-)?has-(?:aria|data)-/.test(name) ||
          hasArguments(name).some((argument) => openArgument.test(argument))
        )
          context.report({
            node,
            messageId: "openArgument",
            data: { name, insteadOfHasAttribute },
          });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
};

export const noSettingInReact: Rule = {
  meta: {
    type: "suggestion",
    docs: { description: "Build form rows in React from JSX." },
    messages: {
      setting:
        "Build the row in JSX: a label, {{control}}, and {{utilities}} ({{controlGuide}}).",
    },
    schema: [],
  },
  create(context) {
    const { utilities, wrapperFolder, controlGuide } = writingOf(context);
    const control = wrapperFolder
      ? `the control from ${wrapperFolder}`
      : "a bare control, which takes Obsidian's look";
    return {
      NewExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "Setting")
          context.report({
            node,
            messageId: "setting",
            data: { control, utilities, controlGuide },
          });
      },
    };
  },
};

type Context = Parameters<NonNullable<Rule["create"]>>[0];

/** Each node under `node`, and the value of each const that an identifier under it names. */
function* reach(
  context: Context,
  node: unknown,
  seen = new Set<unknown>(),
): Generator<AstNode> {
  if (!isAstNode(node) || seen.has(node)) return;
  seen.add(node);
  yield node;
  if (node.type === "Identifier") {
    yield* reach(context, constOf(definitionOf(context, node))?.init, seen);
    return;
  }
  for (const [key, value] of Object.entries(node))
    if (key !== "parent")
      for (const child of Array.isArray(value) ? value : [value])
        yield* reach(context, child, seen);
}

function stringsOf(context: Context, node: unknown): [AstNode, string][] {
  const strings: [AstNode, string][] = [];
  for (const each of reach(context, node))
    if (each.type === "Literal" && typeof each.value === "string")
      strings.push([each, each.value]);
    else if (each.type === "TemplateElement") {
      const { cooked } = each.value as { cooked?: string | null };
      strings.push([each, cooked ?? ""]);
    }
  return strings;
}

function propertyName(context: Context, property: AstNode): string | undefined {
  const { key, computed } = property as { key?: unknown; computed?: boolean };
  if (!isAstNode(key)) return undefined;
  if (key.type === "Identifier" && !computed) return String(key.name);
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  const quasis = key.type === "TemplateLiteral" ? stringsOf(context, key) : [];
  return quasis.length === 1 ? quasis[0]?.[1] : undefined;
}

/** The names that `node` can give a style property: a string, the head of a template, each branch of a conditional, and the value of a const. */
function namesOf(
  context: Context,
  node: unknown,
  seen = new Set<unknown>(),
): [string, "whole" | "head"][] {
  if (!isAstNode(node) || seen.has(node)) return [];
  seen.add(node);
  if (node.type === "Literal")
    return typeof node.value === "string" ? [[node.value, "whole"]] : [];
  if (
    node.type === "TemplateLiteral" &&
    "quasis" in node &&
    Array.isArray(node.quasis) &&
    "expressions" in node &&
    Array.isArray(node.expressions)
  ) {
    const [head] = stringsOf(context, node.quasis[0]);
    if (!head) return [];
    return [[head[1], node.expressions.length === 0 ? "whole" : "head"]];
  }
  if (
    node.type === "ConditionalExpression" &&
    "consequent" in node &&
    "alternate" in node
  )
    return [
      ...namesOf(context, node.consequent, seen),
      ...namesOf(context, node.alternate, seen),
    ];
  if (node.type === "Identifier")
    return namesOf(context, constOf(definitionOf(context, node))?.init, seen);
  return [];
}

function isForeignProperty(name: string, form: "whole" | "head"): boolean {
  if (!name.startsWith("--") || name.startsWith("--zt-")) return false;
  return form === "whole" || !"--zt-".startsWith(name);
}

/** `x.style.setProperty` or a `style` variable's `setProperty`. */
function isSetProperty(callee: AstNode): boolean {
  if (
    callee.type !== "MemberExpression" ||
    callee.property?.type !== "Identifier" ||
    callee.property.name !== "setProperty"
  )
    return false;
  const target = callee.object;
  return (
    (target?.type === "Identifier" && target.name === "style") ||
    (target?.type === "MemberExpression" &&
      target.property?.type === "Identifier" &&
      target.property.name === "style")
  );
}

function isSetCssProps(callee: AstNode): boolean {
  return (
    callee.type === "MemberExpression" &&
    callee.property?.type === "Identifier" &&
    callee.property.name === "setCssProps"
  );
}

export const styleProperty: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Rejects a custom property whose name does not start with --zt-, in a JSX style object, in style.setProperty(…) and in the object of setCssProps(…).",
    },
    messages: {
      property:
        '"{{name}}" is not a ZotLit property. Pass a runtime value as a --zt-* custom property and read it back with a utility, such as zt:border-s-(--zt-annot-color).',
    },
    schema: [],
  },
  create(context) {
    const checkObject = (value: unknown) => {
      for (const each of reach(context, value))
        if (each.type === "Property") {
          const name = propertyName(context, each);
          if (name?.startsWith("--") && !name.startsWith("--zt-"))
            context.report({
              node: each as never,
              messageId: "property",
              data: { name },
            });
        }
    };
    return {
      JSXAttribute(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "style")
          return;
        checkObject(node.value);
      },
      CallExpression(node) {
        const { callee } = node;
        const [first] = node.arguments;
        if (!isAstNode(callee)) return;
        if (isSetCssProps(callee)) checkObject(first);
        else if (isSetProperty(callee))
          for (const [name, form] of namesOf(context, first))
            if (isForeignProperty(name, form))
              context.report({
                node: first as never,
                messageId: "property",
                data: { name },
              });
      },
    };
  },
};

const NATIVE_CONTROLS = new Set(["button", "input", "textarea", "select"]);
const CONTROL_ELEMENTS = new Set([
  "buttonEl",
  "inputEl",
  "selectEl",
  "textAreaEl",
]);
const CLASS_CALLS = new Set(["addClass", "addClasses", "toggleClass", "add"]);

/** The variants and the utility of a class token, split at its top-level colons. */
function partsOf(token: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < token.length; index++) {
    const char = token[index];
    if (char === "[" || char === "(") depth++;
    else if (char === "]" || char === ")") depth--;
    else if (char === ":" && depth === 0) {
      parts.push(token.slice(start, index));
      start = index + 1;
    }
  }
  return [...parts, token.slice(start)];
}

/** A variant that moves the utility onto a descendant, such as *: or [&_svg]:. */
const descendantVariant = /^(?:\*{1,2}|\[&[\s_>~+].*\])$/;

const appearanceUtility =
  /^(?:bg|border|rounded|p[xytrblse]?|pb[se]|h|min-h|max-h|size)(?:-|$)/;
const textNotColor =
  /^text-(?:xs|sm|base|lg|\d*xl|\(length:|\[length:|left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)/;

export function isAppearanceUtility(token: string): boolean {
  const [prefix, ...rest] = partsOf(token);
  const utility = (rest.pop() ?? "")
    .replace(/^!/, "")
    .replace(/!$/, "")
    .replace(/^-/, "");
  if (
    prefix !== "zt" ||
    rest.some((variant) => descendantVariant.test(variant))
  )
    return false;
  return (
    appearanceUtility.test(utility) ||
    (utility.startsWith("text-") && !textNotColor.test(utility))
  );
}

export const nativeControlLayout: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Rejects a background, border, padding, radius, height or text color utility on a bare button, input, textarea or select, which the host app draws.",
    },
    messages: {
      appearance:
        'The host app draws a bare <{{element}}>, so "{{name}}" fights its theme. Keep layout utilities here and draw the control with its kit component, such as Button with a variant (packages/obsidian-kit/registry.json in Obsidian, apps/zotero/registry.json in Zotero). A control whose whole look comes from its utilities, such as a chip, disables this rule on the line and says why the wrapper adds nothing (the obsidian-css skill).',
    },
    schema: [],
  },
  create(context) {
    const check = (element: string, value: unknown) => {
      for (const [node, text] of stringsOf(context, value))
        for (const name of text.split(/\s+/))
          if (isAppearanceUtility(name))
            context.report({
              node: node as never,
              messageId: "appearance",
              data: { element, name },
            });
    };
    return {
      JSXOpeningElement(node) {
        if (
          node.name.type !== "JSXIdentifier" ||
          !NATIVE_CONTROLS.has(node.name.name)
        )
          return;
        for (const attribute of node.attributes)
          if (
            attribute.type === "JSXAttribute" &&
            attribute.name.type === "JSXIdentifier" &&
            attribute.name.name === "className"
          )
            check(node.name.name, attribute.value);
      },
      CallExpression(node) {
        const { callee } = node;
        const [first, second] = node.arguments;
        const name =
          callee.type === "Identifier"
            ? callee.name
            : callee.type === "MemberExpression" &&
                callee.property.type === "Identifier"
              ? callee.property.name
              : undefined;
        if (
          name === "createEl" &&
          first?.type === "Literal" &&
          typeof first.value === "string" &&
          NATIVE_CONTROLS.has(first.value) &&
          second?.type === "ObjectExpression"
        ) {
          for (const property of second.properties)
            if (
              property.type === "Property" &&
              propertyName(context, property) === "cls"
            )
              check(first.value, property.value);
          return;
        }
        if (callee.type !== "MemberExpression" || !CLASS_CALLS.has(name ?? ""))
          return;
        let target = callee.object;
        if (
          name === "add" &&
          target.type === "MemberExpression" &&
          target.property.type === "Identifier" &&
          target.property.name === "classList"
        )
          target = target.object;
        else if (name === "add") return;
        if (
          target.type === "MemberExpression" &&
          target.property.type === "Identifier" &&
          CONTROL_ELEMENTS.has(target.property.name)
        )
          for (const argument of node.arguments)
            check(target.property.name, argument);
      },
    };
  },
};

const ATTRIBUTE_CALLS = new Set([
  "removeAttribute",
  "setAttr",
  "setAttribute",
  "toggleAttribute",
]);

export const noHiddenAttribute: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects the HTML hidden attribute in imperative DOM: an assignment to hidden, hidden in the attr of a created element, and an attribute call that names it.",
    },
    messages: {
      hidden:
        "Show or hide the element with el.toggle(visible), el.show() or el.hide(). A display from the CSS of Obsidian or from a utility overrides the hidden attribute, so the element can stay visible.",
    },
    schema: [],
  },
  create(context) {
    return {
      AssignmentExpression(node) {
        if (
          node.left.type === "MemberExpression" &&
          !node.left.computed &&
          node.left.property.type === "Identifier" &&
          node.left.property.name === "hidden"
        )
          context.report({ node, messageId: "hidden" });
      },
      Property(node) {
        if (
          propertyName(context, node) !== "attr" ||
          node.value.type !== "ObjectExpression"
        )
          return;
        for (const attribute of node.value.properties)
          if (
            attribute.type === "Property" &&
            propertyName(context, attribute) === "hidden"
          )
            context.report({ node: attribute, messageId: "hidden" });
      },
      CallExpression(node) {
        const [first] = node.arguments;
        if (
          node.callee.type === "MemberExpression" &&
          node.callee.property.type === "Identifier" &&
          ATTRIBUTE_CALLS.has(node.callee.property.name) &&
          first?.type === "Literal" &&
          first.value === "hidden"
        )
          context.report({ node, messageId: "hidden" });
      },
    };
  },
};

export const noRawInset: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects env(safe-area-inset-*), --safe-area-inset-bottom and --keyboard-height in a string.",
    },
    messages: { rawInset: "{{message}}" },
    schema: [],
  },
  create(context) {
    const writing = writingOf(context);
    const check = (node: Node, text: string) => {
      for (const [name] of text.matchAll(rawInset))
        context.report({
          node,
          messageId: "rawInset",
          data: { message: rawInsetMessage(name, writing) },
        });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
};

const UI_ROOTS = new Set([
  "ItemView",
  "FileView",
  "TextFileView",
  "EditableFileView",
  "Modal",
  "HoverPopover",
  "SingletonHoverPopover",
]);

function rootName(context: Context, node: unknown): string | undefined {
  if (!isAstNode(node) || node.type !== "Identifier") return undefined;
  const name = importOf(definitionOf(context, node))?.name;
  return name !== undefined && UI_ROOTS.has(name) ? name : undefined;
}

function marksRoot(context: Context, node: AstNode): boolean {
  for (const each of reach(context, node)) {
    if (
      each.type === "CallExpression" &&
      each.callee?.type === "Identifier" &&
      each.callee.name === "frameDialog"
    )
      return true;
    if (
      (each.type === "Literal" &&
        typeof each.value === "string" &&
        each.value.split(/\s+/).includes("zt-root")) ||
      (each.type === "TemplateElement" &&
        ((each.value as { cooked?: string | null }).cooked ?? "")
          .split(/\s+/)
          .includes("zt-root"))
    )
      return true;
  }
  return false;
}

export const uiRoot: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects a class that extends an Obsidian view, modal or hover popover, and a new Modal, whose code names no zt-root and calls no frameDialog.",
    },
    messages: {
      root: 'Mark the root of this {{name}} with zt-root before you render into it, such as contentEl.addClass("zt-root"), or call frameDialog(this) for a modal: without it, the browser and Obsidian defaults reach the zt: utilities inside (the obsidian-css skill, Scoped preflight).',
    },
    schema: [],
  },
  create(context) {
    const check = (root: unknown, superClass: unknown, id: unknown) => {
      const name = rootName(context, superClass);
      if (name !== undefined && isAstNode(root) && !marksRoot(context, root))
        context.report({
          node: (id ?? root) as never,
          messageId: "root",
          data: { name },
        });
    };
    return {
      ClassDeclaration: (node) => check(node, node.superClass, node.id),
      ClassExpression: (node) => check(node, node.superClass, node.id),
      NewExpression(node) {
        if (rootName(context, node.callee) !== "Modal") return;
        let scope: unknown = node;
        while (isAstNode(scope) && !FUNCTION_SCOPES.has(scope.type))
          scope = scope.parent;
        if (isAstNode(scope) && !marksRoot(context, scope))
          context.report({
            node,
            messageId: "root",
            data: { name: "Modal" },
          });
      },
    };
  },
};

const FUNCTION_SCOPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "Program",
]);

export default {
  meta: { name: "zotlit-css" },
  rules: {
    "class-in-cn": classInCn,
    "native-control-layout": nativeControlLayout,
    "no-ancestor-has-variant": noAncestorHasVariant,
    "no-hidden-attribute": noHiddenAttribute,
    "no-obsidian-class": noObsidianClass,
    "no-open-has-argument": noOpenHasArgument,
    "no-raw-inset": noRawInset,
    "no-setting-in-react": noSettingInReact,
    "style-property": styleProperty,
    "ui-root": uiRoot,
  },
};
