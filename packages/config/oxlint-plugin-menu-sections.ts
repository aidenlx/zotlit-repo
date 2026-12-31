import type { RuleTester } from "oxlint/plugins-dev";

import { regex } from "@zotlit/config/regex";

import { hostWritingOf } from "./oxlint-package-writing.ts";

type Rule = Parameters<RuleTester["run"]>[1];

export const noLiteralMenuSection: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require menu section names from a registered list.",
    },
    messages: {
      literal:
        'Take the section from MENU_SECTION (@zotlit/plugin-kernel/menu-section.ts) or menuSections(…) (@zotlit/obsidian-kit/menu-events.ts); a section the menu never registered sorts below "Delete".',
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
          callee.property.name !== "setSection"
        )
          return;
        const [section] = node.arguments;
        if (
          (section?.type === "Literal" && typeof section.value === "string") ||
          (section?.type === "TemplateLiteral" &&
            section.expressions.length === 0)
        )
          context.report({ node: section, messageId: "literal" });
      },
    };
  },
};

type Context = Parameters<NonNullable<Rule["create"]>>[0];
type Node = Parameters<Context["sourceCode"]["getScope"]>[0];

function memberName(callee: Node): string | undefined {
  return callee.type === "MemberExpression" &&
    callee.property.type === "Identifier"
    ? callee.property.name
    : undefined;
}

function isFunction(node: Node | null | undefined): boolean {
  return (
    node?.type === "ArrowFunctionExpression" ||
    node?.type === "FunctionExpression" ||
    node?.type === "FunctionDeclaration"
  );
}

function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string"
  );
}

/** Each node under `node`, not entering a nested function. */
function* ownNodes(node: Node): Generator<Node> {
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (!isNode(child)) continue;
      yield child;
      if (!isFunction(child)) yield* ownNodes(child);
    }
  }
}

type Call = Extract<Node, { type: "CallExpression" }>;

/** The method calls in a function's own body, by name. */
function ownCalls(fn: Node): Map<string, Call[]> {
  const calls = new Map<string, Call[]>();
  const body =
    fn.type === "ArrowFunctionExpression" || fn.type === "FunctionExpression"
      ? fn.body
      : null;
  if (!body) return calls;
  for (const node of [body, ...ownNodes(body)])
    if (node.type === "CallExpression") {
      const name = memberName(node.callee);
      if (name !== undefined)
        calls.set(name, [...(calls.get(name) ?? []), node]);
    }
  return calls;
}

function isFalse(node: Node | undefined): boolean {
  return node?.type === "Literal" && node.value === false;
}

/** Whether a section argument names the danger section: `MENU_SECTION.danger`, `SECTION.danger`, or a `const` that holds one. */
function isDanger(context: Context, node: Node | undefined): boolean {
  if (!node) return false;
  if (node.type === "MemberExpression")
    return (
      (node.property.type === "Identifier" &&
        !node.computed &&
        node.property.name === "danger") ||
      (node.property.type === "Literal" && node.property.value === "danger")
    );
  if (node.type === "Literal") return node.value === "danger";
  if (node.type !== "Identifier") return false;
  for (
    let scope = context.sourceCode.getScope(node);
    scope != null;
    scope = scope.upper!
  ) {
    const def = scope.set.get(node.name)?.defs[0];
    if (!def) continue;
    const declarator = def.node;
    return (
      declarator.type === "VariableDeclarator" &&
      isDanger(context, declarator.init ?? undefined)
    );
  }
  return false;
}

export const menuItemLook: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require each menu entry to set its icon (or setNoIcon or setIsLabel), and each danger entry to call setWarning(true).",
    },
    messages: {
      icon: "Give this entry an icon with setIcon(…). A menu whose rows are a list of names calls setNoIcon() where it is made, and a report line calls setIsLabel(true). See the obsidian-actions skill.",
      warning:
        "Call setWarning(true) on an entry of the danger section, so the entry that replaces or deletes the user's work shows red.",
      inline:
        "Pass addItem an inline callback, so lint can see the icon and the section of the entry.",
    },
    schema: [],
  },
  create(context) {
    /** Whether `menu` is a menu that lists names: it calls setNoIcon() where it is made, or in the function that fills it. */
    const listsNames = (menu: Node, at: Node): boolean => {
      for (
        let link: Node | undefined = menu;
        link?.type === "CallExpression";
        link =
          link.callee.type === "MemberExpression"
            ? link.callee.object
            : undefined
      )
        if (memberName(link.callee) === "setNoIcon") return true;
      if (menu.type !== "Identifier") return false;
      for (
        let scope = context.sourceCode.getScope(at);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(menu.name);
        if (!variable) continue;
        const declarator = variable.defs[0]?.node;
        if (
          declarator?.type === "VariableDeclarator" &&
          declarator.init &&
          listsNames(declarator.init, at)
        )
          return true;
        return variable.references.some((reference) => {
          const member = reference.identifier.parent as Node | undefined;
          return (
            member?.type === "MemberExpression" &&
            member.object === reference.identifier &&
            memberName(member) === "setNoIcon" &&
            member.parent?.type === "CallExpression"
          );
        });
      }
      return false;
    };
    return {
      CallExpression(node) {
        if (memberName(node.callee) !== "addItem") return;
        const [callback] = node.arguments;
        if (!callback) return;
        if (!isFunction(callback)) {
          context.report({ node: callback, messageId: "inline" });
          return;
        }
        const calls = ownCalls(callback);
        const icon = (calls.get("setIcon") ?? []).some((call) => {
          const [name] = call.arguments;
          return (
            name !== undefined &&
            !(name.type === "Literal" && name.value === null) &&
            !(name.type === "Identifier" && name.name === "undefined")
          );
        });
        const menu =
          node.callee.type === "MemberExpression"
            ? node.callee.object
            : undefined;
        if (
          !icon &&
          !calls.has("setIsLabel") &&
          !(menu && listsNames(menu, node))
        )
          context.report({ node, messageId: "icon" });
        if (
          (calls.get("setSection") ?? []).some((call) =>
            isDanger(context, call.arguments[0]),
          ) &&
          !(calls.get("setWarning") ?? []).some(
            (call) => call.arguments.length > 0 && !isFalse(call.arguments[0]),
          )
        )
          context.report({ node, messageId: "warning" });
      },
    };
  },
};

/** The functions that run later than the one that registers them. */
const DEFERRED = new Set([
  "then",
  "catch",
  "finally",
  "setTimeout",
  "requestAnimationFrame",
  "queueMicrotask",
]);

export const syncMenuConstruction: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject an await, or a deferred callback, between the start of a menu and an addItem; only onClick may await.",
    },
    messages: {
      async:
        "Build the menu entry synchronously: Obsidian shows the menu at once, so an entry added after an await does not appear. Await in onClick, and read what the click needs (a trigger's box) before its first await.",
    },
    schema: [],
  },
  create(context) {
    const enclosingFunction = (node: Node): Node | null => {
      for (let at = node.parent; at; at = at.parent)
        if (isFunction(at)) return at;
      return null;
    };
    const isArgumentOf = (
      fn: Node,
      names: (name: string) => boolean,
    ): boolean => {
      const call = fn.parent;
      if (
        call?.type !== "CallExpression" ||
        !call.arguments.includes(fn as never)
      )
        return false;
      const name =
        call.callee.type === "Identifier"
          ? call.callee.name
          : memberName(call.callee);
      return name !== undefined && names(name);
    };
    return {
      CallExpression(node) {
        if (memberName(node.callee) !== "addItem") return;
        const [callback] = node.arguments;
        if (
          callback &&
          isFunction(callback) &&
          (callback as { async?: boolean }).async
        )
          context.report({ node: callback, messageId: "async" });
        const fn = enclosingFunction(node);
        if (!fn) return;
        if (isArgumentOf(fn, (name) => DEFERRED.has(name))) {
          context.report({ node, messageId: "async" });
          return;
        }
        if (!(fn as { async?: boolean }).async) return;
        const body = (fn as { body?: Node }).body;
        if (!body) return;
        for (const inner of ownNodes(body))
          if (
            (inner.type === "AwaitExpression" ||
              (inner.type === "ForOfStatement" && inner.await)) &&
            inner.range[0] < node.range[0]
          ) {
            context.report({ node, messageId: "async" });
            return;
          }
      },
      AwaitExpression(node) {
        for (let fn = enclosingFunction(node); fn; fn = enclosingFunction(fn)) {
          if (isArgumentOf(fn, (name) => name === "onClick")) return;
          if (isArgumentOf(fn, (name) => name === "addItem")) {
            context.report({ node, messageId: "async" });
            return;
          }
        }
      },
    };
  },
};

/** The events of a press: a click, a key or a pointer button. A menu that one of them opens belongs under its control. */
const PRESS_EVENTS = new Set([
  "auxclick",
  "click",
  "dblclick",
  "keydown",
  "keyup",
  "mousedown",
  "mouseup",
  "pointerdown",
  "pointerup",
]);

const PRESS_PROPS = new Set([
  "onAuxClick",
  "onClick",
  "onDblClick",
  "onKeyDown",
  "onKeyUp",
  "onMouseDown",
  "onMouseUp",
  "onPointerDown",
  "onPointerUp",
]);

const POINTER_COORDINATE = regex("\\b(?:client|page|screen)[XY]\\b");

function* allNodes(node: Node): Generator<Node> {
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (!isNode(child)) continue;
      yield child;
      yield* allNodes(child);
    }
  }
}

export const anchorToControl: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject showAtMouseEvent, or a menu placed at the pointer, in a press handler of this file; a menu that a control opens is anchored under it.",
    },
    messages: {
      pointer:
        "{{insteadOfMenuAtPointer}}: a key press carries clientX and clientY of 0, and the pointer is not the control. showAtMouseEvent is for a right-click (contextmenu).",
    },
    schema: [],
  },
  create(context) {
    const { insteadOfMenuAtPointer } = hostWritingOf(context);
    const program: Node = context.sourceCode.ast;
    const functions = new Map<string, Node[]>();
    const roots: Node[] = [];
    const define = (name: string, fn: Node) =>
      functions.set(name, [...(functions.get(name) ?? []), fn]);
    const root = (value: Node | null | undefined) => {
      if (!value) return;
      if (value.type === "JSXExpressionContainer")
        return root(value.expression);
      if (
        isFunction(value) ||
        value.type === "Identifier" ||
        value.type === "MemberExpression"
      )
        roots.push(value);
    };
    const eventName = (node: Node | undefined): string | undefined =>
      node?.type === "Literal" && typeof node.value === "string"
        ? node.value
        : undefined;
    for (const node of allNodes(program)) {
      if (node.type === "FunctionDeclaration" && node.id)
        define(node.id.name, node);
      if (
        node.type === "VariableDeclarator" &&
        node.id.type === "Identifier" &&
        isFunction(node.init)
      )
        define(node.id.name, node.init!);
      if (
        (node.type === "MethodDefinition" ||
          node.type === "PropertyDefinition") &&
        node.value &&
        isFunction(node.value)
      ) {
        const key = node.key;
        if (key.type === "Identifier" || key.type === "PrivateIdentifier")
          define(key.name, node.value);
      }
      if (
        node.type === "JSXAttribute" &&
        node.name.type === "JSXIdentifier" &&
        PRESS_PROPS.has(node.name.name)
      )
        root(node.value);
      if (node.type === "CallExpression") {
        const name =
          memberName(node.callee) ??
          (node.callee.type === "Identifier" ? node.callee.name : undefined);
        const args = node.arguments as Node[];
        if (
          name === "addEventListener" ||
          name === "on" ||
          name === "onClickEvent"
        ) {
          if (name === "onClickEvent") root(args[0]);
          else if (PRESS_EVENTS.has(eventName(args[0]) ?? ""))
            root(args.at(-1));
        }
        if (
          name === "registerDomEvent" &&
          PRESS_EVENTS.has(eventName(args[1]) ?? "")
        )
          root(args[2]);
        if (name === "onClick" && node.callee.type === "MemberExpression")
          root(args[0]);
        if (name === "domEventHandlers" && args[0]?.type === "ObjectExpression")
          for (const property of args[0].properties)
            if (
              property.type === "Property" &&
              property.key.type === "Identifier" &&
              PRESS_EVENTS.has(property.key.name)
            )
              root(property.value);
      }
      if (
        node.type === "AssignmentExpression" &&
        node.left.type === "MemberExpression" &&
        node.left.property.type === "Identifier" &&
        PRESS_EVENTS.has(node.left.property.name.replace(regex("^on"), ""))
      )
        root(node.right);
    }
    return {
      "Program:exit"() {
        const seen = new Set<Node>();
        const queue = [...roots];
        while (queue.length > 0) {
          const next = queue.pop()!;
          if (next.type === "Identifier" || next.type === "MemberExpression") {
            const name =
              next.type === "Identifier"
                ? next.name
                : next.property.type === "Identifier" ||
                    next.property.type === "PrivateIdentifier"
                  ? next.property.name
                  : undefined;
            if (name !== undefined) queue.push(...(functions.get(name) ?? []));
            continue;
          }
          if (seen.has(next)) continue;
          seen.add(next);
          for (const inner of allNodes(next)) {
            if (inner.type !== "CallExpression") continue;
            const name = memberName(inner.callee);
            if (
              name === "showAtMouseEvent" ||
              (name === "showAtPosition" &&
                POINTER_COORDINATE.test(context.sourceCode.getText(inner)))
            )
              context.report({
                node: inner,
                messageId: "pointer",
                data: { insteadOfMenuAtPointer },
              });
            if (
              inner.callee.type === "Identifier" ||
              inner.callee.type === "MemberExpression"
            )
              queue.push(inner.callee);
          }
        }
      },
    };
  },
};

/** The calls that make a raised menu: it registers its sections from its event and raises the event. */
const RAISED_MENU = new Set(["raiseMenu", "menuSections", "menuEvent"]);

export const raisedMenuSections: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject addSeparator() in a file that raises a menu or takes its sections from a menu event; a raised menu groups its entries with sections.",
    },
    messages: {
      separator:
        "Group the entries of a raised menu with setSection(…) from its registered sections (menuSections, @zotlit/obsidian-kit/menu-events.ts) instead of addSeparator(): a listener of the zotlit:*-menu event places its entries by section, and Obsidian draws the line between sections.",
    },
    schema: [],
  },
  create(context) {
    const separators: Node[] = [];
    let raised = false;
    return {
      CallExpression(node) {
        const name =
          node.callee.type === "Identifier"
            ? node.callee.name
            : memberName(node.callee);
        if (name !== undefined && RAISED_MENU.has(name)) raised = true;
        if (name === "addSeparator") separators.push(node);
      },
      "Program:exit"() {
        if (raised)
          for (const node of separators)
            context.report({ node, messageId: "separator" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-menu" },
  rules: {
    "no-literal-section": noLiteralMenuSection,
    "item-look": menuItemLook,
    "sync-construction": syncMenuConstruction,
    "anchor-to-control": anchorToControl,
    "raised-menu-sections": raisedMenuSections,
  },
};
