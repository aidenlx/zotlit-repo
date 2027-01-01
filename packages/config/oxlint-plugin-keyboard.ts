import type { RuleTester } from "oxlint/plugins-dev";

import { constOf, definitionOf } from "./oxlint-ast.ts";

type Rule = Parameters<RuleTester["run"]>[1];

interface AstNode {
  readonly type: string;
  readonly parent?: AstNode | null;
  readonly name?: unknown;
  readonly value?: unknown;
  readonly computed?: boolean;
  readonly object?: AstNode;
  readonly property?: AstNode;
  readonly callee?: AstNode;
  readonly arguments?: readonly AstNode[];
  readonly expression?: AstNode;
  readonly expressions?: readonly AstNode[];
  readonly quasis?: readonly { readonly value: { readonly cooked: string } }[];
  readonly body?: readonly AstNode[];
  readonly kind?: string;
  readonly declarations?: readonly AstNode[];
  readonly declaration?: AstNode | null;
  readonly id?: AstNode;
  readonly init?: AstNode | null;
}

function memberName(node: AstNode | undefined): string | null {
  return node?.type === "MemberExpression" &&
    !node.computed &&
    node.property?.type === "Identifier"
    ? String(node.property.name)
    : null;
}

function calleeName(call: AstNode): string | null {
  return call.callee?.type === "Identifier"
    ? String(call.callee.name)
    : memberName(call.callee);
}

function isKeyEvent(node: AstNode | undefined): boolean {
  return (
    node?.type === "Literal" && /^key(?:down|up)$/.test(String(node.value))
  );
}

const jsxKeyProps = new Set([
  "onKeyDown",
  "onKeyUp",
  "onKeyDownCapture",
  "onKeyUpCapture",
]);

function isKeyHandler(fn: AstNode): boolean {
  const { parent } = fn;
  if (parent?.type === "JSXExpressionContainer") {
    const attr = parent.parent;
    const prop = attr?.type === "JSXAttribute" ? (attr.name as AstNode) : null;
    return prop?.type === "JSXIdentifier" && jsxKeyProps.has(String(prop.name));
  }
  if (parent?.type !== "CallExpression") return false;
  const args = parent.arguments ?? [];
  switch (calleeName(parent)) {
    case "addEventListener":
      return args[1] === fn && isKeyEvent(args[0]);
    case "registerDomEvent":
      return args[2] === fn && isKeyEvent(args[1]);
    case "register":
      return args.length === 3 && args[2] === fn;
    case "registerKeymap":
      return args.length === 4 && args[3] === fn;
    default:
      return false;
  }
}

function inKeyHandler(node: AstNode): boolean {
  for (let at = node.parent; at != null; at = at.parent)
    if (
      (at.type === "ArrowFunctionExpression" ||
        at.type === "FunctionExpression") &&
      isKeyHandler(at)
    )
      return true;
  return false;
}

const layerSelector =
  /\[popover|:popover-open|\[role\s*=\s*["']?(?:menu|menuitem\w*|dialog|alertdialog)["']?\s*\]|\[aria-(?:haspopup|expanded)|has-active-menu|(?:^|[\s,>+~(])dialog(?![\w-])|\.(?:menu|menu-item|modal|modal-container|suggestion-container|suggestion-item|prompt|popover|hover-popover)(?![\w-])/;

const layerClass = /^(?:has-active-menu|is-open|popover-open)$/;

const layerAttribute = /^(?:popover|aria-haspopup|aria-expanded)$/;

const selectorMethods = new Set([
  "closest",
  "matches",
  "querySelector",
  "querySelectorAll",
]);

export const noLayerCheck: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow key handlers that inspect the DOM for another open layer.",
    },
    messages: {
      layerCheck:
        "A key handler that inspects the DOM to see whether another layer is open is a Scope missing in that layer (apps/obsidian/policies/keyboard-scope.md).",
    },
    schema: [],
  },
  create(context) {
    const constants = new Map<string, string>();
    const text = (node: AstNode | undefined): string | null => {
      if (node?.type === "Literal" && typeof node.value === "string")
        return node.value;
      if (node?.type === "TemplateLiteral")
        return (node.quasis ?? [])
          .map(
            (quasi, i) =>
              quasi.value.cooked + (text(node.expressions?.[i]) ?? ""),
          )
          .join("");
      if (node?.type === "Identifier")
        return constants.get(String(node.name)) ?? null;
      return null;
    };
    return {
      Program(program) {
        for (let statement of (program as AstNode).body ?? []) {
          if (statement.type === "ExportNamedDeclaration")
            statement = statement.declaration ?? statement;
          if (
            statement.type !== "VariableDeclaration" ||
            statement.kind !== "const"
          )
            continue;
          for (const { id, init } of statement.declarations ?? []) {
            if (id?.type !== "Identifier" || init == null) continue;
            const value = text(init);
            if (value !== null) constants.set(String(id.name), value);
          }
        }
      },
      CallExpression(node) {
        const call = node as AstNode;
        const name = memberName(call.callee);
        if (name === null) return;
        const arg = text(call.arguments?.[0]);
        if (arg === null) return;
        const probes =
          (selectorMethods.has(name) && layerSelector.test(arg)) ||
          (name === "hasClass" && layerClass.test(arg)) ||
          (name === "contains" &&
            memberName(call.callee?.object) === "classList" &&
            layerClass.test(arg)) ||
          ((name === "hasAttribute" || name === "getAttribute") &&
            layerAttribute.test(arg));
        if (probes && inKeyHandler(call))
          context.report({ node, messageId: "layerCheck" });
      },
    };
  },
};

const keyEventProperties = new Set(["keyCode", "which", "isComposing"]);

export const noKeyEventProperty: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow reading keyCode, which and isComposing outside the key module.",
    },
    messages: {
      keyEventProperty:
        "Call composing() from @zotlit/ui (packages/ui/src/ime.ts): that module is the one place that reads keyCode, which and isComposing. In e2e journeys, use page.input (packages/e2e/src/page-input.ts).",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        const name = memberName(node as AstNode);
        if (name !== null && keyEventProperties.has(name))
          context.report({ node, messageId: "keyEventProperty" });
      },
      Property(node) {
        const { key, parent } = node;
        if (
          parent.type === "ObjectPattern" &&
          key.type === "Identifier" &&
          keyEventProperties.has(String(key.name))
        )
          context.report({ node, messageId: "keyEventProperty" });
      },
    };
  },
};

const COMMIT_KEYS: ReadonlySet<unknown> = new Set(["Enter", "Escape"]);

const TEXT_TAGS: ReadonlySet<string> = new Set(["input", "textarea"]);

const NOT_PLUGIN_CODE =
  /\.(?:test|bench)\.tsx?$|\/(?:__fixtures__|__mocks__)\//u;

type JsxAttribute = AstNode & {
  readonly value?: AstNode | null;
  readonly parent?:
    | (AstNode & { readonly attributes?: readonly AstNode[] })
    | null;
};

/** Whether a JSX key attribute sits on an element that takes text: an input, a textarea or a contenteditable element. */
function onTextElement(attr: JsxAttribute): boolean {
  const opening = attr.parent;
  if (opening?.type !== "JSXOpeningElement") return false;
  const name = opening.name as AstNode | undefined;
  if (name?.type === "JSXIdentifier" && TEXT_TAGS.has(String(name.name)))
    return true;
  return (opening.attributes ?? []).some(
    (attribute) =>
      attribute.type === "JSXAttribute" &&
      (attribute.name as AstNode | undefined)?.name === "contentEditable",
  );
}

const CREATES_ELEMENT: ReadonlySet<string> = new Set([
  "createEl",
  "createElement",
]);

function createsTextElement(init: AstNode | undefined): boolean {
  return (
    init?.type === "CallExpression" &&
    CREATES_ELEMENT.has(memberName(init.callee) ?? "") &&
    TEXT_TAGS.has(String(init.arguments?.[0]?.value))
  );
}

function isFunction(node: AstNode | null | undefined): boolean {
  return (
    node?.type === "ArrowFunctionExpression" ||
    node?.type === "FunctionExpression" ||
    node?.type === "FunctionDeclaration"
  );
}

function functionsAround(node: AstNode): AstNode[] {
  const around: AstNode[] = [];
  for (let at = node.parent; at != null; at = at.parent)
    if (isFunction(at)) around.push(at);
  return around;
}

export const imeGuard: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a key handler of an input, a textarea or a contenteditable element, or of a Scope that an input or a textarea holds while it has the focus, that acts on Enter or Escape and never asks composing() whether an input method is composing.",
    },
    messages: {
      composing:
        "Return early while composing(event) holds, or wrap the handler in unlessComposing (@zotlit/ui, packages/ui/src/ime.ts), so Enter and Escape reach the input method that takes or drops a candidate.",
    },
    schema: [],
  },
  create(context) {
    if (NOT_PLUGIN_CODE.test(context.filename.replaceAll("\\", "/"))) return {};
    const handlers = new Set<AstNode>();
    const acting = new Set<AstNode>();
    const guarded = new Set<AstNode>();
    const textScopes = new Set<AstNode>();
    const scopeKeys: { readonly scope: AstNode; readonly handler: AstNode }[] =
      [];
    const declarationOf = (node: AstNode | undefined): AstNode | undefined =>
      node?.type === "Identifier"
        ? definitionOf(context, node)?.node
        : undefined;
    const initOf = (node: AstNode | undefined): AstNode | undefined =>
      node?.type === "Identifier"
        ? constOf(definitionOf(context, node))?.init
        : undefined;
    const handlerOf = (expression: AstNode | undefined): AstNode | null => {
      if (isFunction(expression)) return expression!;
      if (expression?.type !== "Identifier") return null;
      const definition = definitionOf(context, expression);
      const declared = definition?.node;
      if (isFunction(declared)) return declared!;
      const init = constOf(definition)?.init;
      return isFunction(init) ? init! : null;
    };
    return {
      JSXAttribute(node) {
        const attr = node as JsxAttribute;
        const name = attr.name as AstNode | undefined;
        if (
          name?.type !== "JSXIdentifier" ||
          !jsxKeyProps.has(String(name.name)) ||
          attr.value?.type !== "JSXExpressionContainer" ||
          !onTextElement(attr)
        )
          return;
        const handler = handlerOf(attr.value.expression);
        if (handler) handlers.add(handler);
      },
      Literal(node) {
        const literal = node as AstNode;
        if (COMMIT_KEYS.has(literal.value))
          for (const around of functionsAround(literal)) acting.add(around);
      },
      CallExpression(node) {
        const call = node as AstNode;
        const [first, second, third] = call.arguments ?? [];
        switch (calleeName(call)) {
          case "composing":
            for (const around of functionsAround(call)) guarded.add(around);
            break;
          case "holdScopeWhileFocused": {
            const scope = declarationOf(second);
            if (scope && createsTextElement(initOf(first)))
              textScopes.add(scope);
            break;
          }
          case "register": {
            const scope = declarationOf(call.callee?.object);
            const handler = handlerOf(third);
            if (scope && handler && COMMIT_KEYS.has(second?.value))
              scopeKeys.push({ scope, handler });
            break;
          }
          default:
        }
      },
      "Program:exit"() {
        for (const { scope, handler } of scopeKeys)
          if (textScopes.has(scope)) {
            handlers.add(handler);
            acting.add(handler);
          }
        for (const handler of handlers)
          if (acting.has(handler) && !guarded.has(handler))
            context.report({ node: handler as never, messageId: "composing" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-keyboard" },
  rules: {
    "no-layer-check": noLayerCheck,
    "no-key-event-property": noKeyEventProperty,
    "ime-guard": imeGuard,
  },
};
