import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

import type { AstNode } from "./oxlint-ast.ts";
import { definitionOf, WINDOW_OBJECTS } from "./oxlint-ast.ts";
import type { FileZone, PackageZones } from "./runtime-zones.ts";
import { packageZones, ZONES, zoneOfPath } from "./runtime-zones.ts";

type Rule = Parameters<RuleTester["run"]>[1];
type Context = Parameters<NonNullable<Rule["create"]>>[0];
type Node = Parameters<Context["sourceCode"]["getScope"]>[0];

const domConstructors = new Set([
  "Node",
  "Element",
  "HTMLElement",
  "HTMLAnchorElement",
  "SVGElement",
  "Event",
  "UIEvent",
  "MouseEvent",
  "KeyboardEvent",
  "ClipboardEvent",
  "AnimationEvent",
  "BeforeUnloadEvent",
  "CloseEvent",
  "CompositionEvent",
  "CustomEvent",
  "DragEvent",
  "ErrorEvent",
  "FocusEvent",
  "HashChangeEvent",
  "InputEvent",
  "MessageEvent",
  "PageTransitionEvent",
  "PointerEvent",
  "PopStateEvent",
  "ProgressEvent",
  "PromiseRejectionEvent",
  "SecurityPolicyViolationEvent",
  "StorageEvent",
  "SubmitEvent",
  "TouchEvent",
  "ToggleEvent",
  "TransitionEvent",
  "WheelEvent",
]);

function isWindowLocalConstructor(name: string): boolean {
  return (
    domConstructors.has(name) ||
    ((name.startsWith("HTML") || name.startsWith("SVG")) &&
      name.endsWith("Element"))
  );
}

export const noCrossWindowInstanceof: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require Obsidian's cross-window DOM type checks.",
    },
    messages: {
      crossWindow:
        "Use `{{replacement}}`; global DOM constructors do not match pop-out window objects.",
    },
    schema: [],
  },
  create(context) {
    return {
      BinaryExpression(node) {
        if (
          node.operator !== "instanceof" ||
          node.right.type !== "Identifier" ||
          !isWindowLocalConstructor(node.right.name)
        )
          return;
        const left = context.sourceCode.getText(node.left);
        const receiver =
          node.left.type === "Identifier" ||
          node.left.type === "MemberExpression" ||
          node.left.type === "CallExpression"
            ? left
            : `(${left})`;
        context.report({
          node,
          messageId: "crossWindow",
          data: {
            type: node.right.name,
            replacement: `${receiver}.instanceOf(${node.right.name})`,
          },
        });
      },
    };
  },
};

const timers = new Set([
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
]);

export const noGlobalTimer: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require timers from the window the UI stands in.",
    },
    messages: {
      globalTimer:
        "Call {{name}} on node.win, or on activeWindow when focus owns the work; a global timer runs on the main window, not the pop-out.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === "Identifier"
            ? callee.name
            : callee.type === "MemberExpression" &&
                callee.object.type === "Identifier" &&
                (callee.object.name === "window" ||
                  callee.object.name === "globalThis") &&
                callee.property.type === "Identifier"
              ? callee.property.name
              : null;
        if (name !== null && timers.has(name))
          context.report({ node, messageId: "globalTimer", data: { name } });
      },
    };
  },
};

const sharedWindows = new Set(["window", "globalThis", "self", "activeWindow"]);
const sharedDocuments = new Set(["document", "activeDocument"]);

function unwrapped(node: Node): Node {
  let value = node;
  while (
    value.type === "TSAsExpression" ||
    value.type === "TSSatisfiesExpression" ||
    value.type === "TSNonNullExpression" ||
    value.type === "TSTypeAssertion" ||
    value.type === "ParenthesizedExpression"
  )
    value = value.expression;
  return value;
}

export const noGlobalResizeObserver: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a ResizeObserver from the window of the element it observes.",
    },
    messages: {
      globalResizeObserver:
        "Use observeResize from @zotlit/obsidian-kit/observe-resize.ts, or the ResizeObserver of the element's own window (el.win); the ResizeObserver of the main window or of the focused window never reports an element in another window.",
    },
    schema: [],
  },
  create(context) {
    const definition = (node: Node, name: string) => {
      for (
        let scope = context.sourceCode.getScope(node);
        scope != null;
        scope = scope.upper!
      ) {
        const def = scope.set.get(name)?.defs[0];
        if (def) return def;
      }
      return null;
    };
    const sharedDocument = (value: Node): boolean =>
      value.type === "Identifier" &&
      sharedDocuments.has(value.name) &&
      !definition(value, value.name);
    const sharedWindow = (node: Node): boolean => {
      const value = unwrapped(node);
      if (value.type === "Identifier")
        return sharedWindows.has(value.name) && !definition(value, value.name);
      return (
        value.type === "MemberExpression" &&
        value.property.type === "Identifier" &&
        value.property.name === "defaultView" &&
        sharedDocument(unwrapped(value.object))
      );
    };
    const global = (callee: Node): boolean => {
      if (callee.type === "MemberExpression")
        return (
          callee.property.type === "Identifier" &&
          callee.property.name === "ResizeObserver" &&
          sharedWindow(callee.object)
        );
      if (callee.type !== "Identifier" || callee.name !== "ResizeObserver")
        return false;
      const def = definition(callee, callee.name);
      if (!def) return true;
      const declarator = def.node;
      return (
        declarator.type === "VariableDeclarator" &&
        declarator.id.type === "ObjectPattern" &&
        declarator.init != null &&
        sharedWindow(declarator.init)
      );
    };
    return {
      NewExpression(node) {
        if (global(unwrapped(node.callee)))
          context.report({ node, messageId: "globalResizeObserver" });
      },
    };
  },
};

const popoverMembers = new Set(["togglePopover"]);
const popoverAttributes = new Set(["popover"]);
const attributeLikeObjects = new Set(["dataset", "style"]);
const attributeSetters = new Set([
  "setAttribute",
  "toggleAttribute",
  "setAttr",
  "attr",
]);

export const noHtmlPopover: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow the HTML popover attribute and togglePopover(), which put an element in the top layer.",
    },
    messages: {
      topLayer:
        "An element in the top layer paints over Obsidian's tooltips, notices, menus and modals. Use the Obsidian Menu or PinnedPopover from @zotlit/obsidian-kit, which stay on the body at the menu layer (apps/obsidian/docs/adr/0044-menus-and-popovers-are-obsidians-own-primitives.md).",
    },
    schema: [],
  },
  create(context) {
    const named = (node: Node, names: ReadonlySet<string>): boolean =>
      (node.type === "Identifier" && names.has(node.name)) ||
      (node.type === "Literal" &&
        typeof node.value === "string" &&
        names.has(node.value));
    return {
      JSXAttribute(node) {
        if (
          node.name.type === "JSXIdentifier" &&
          popoverAttributes.has(node.name.name)
        )
          context.report({ node, messageId: "topLayer" });
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression") return;
        if (!callee.computed && named(callee.property, popoverMembers))
          context.report({ node, messageId: "topLayer" });
        const [first] = node.arguments;
        if (
          !callee.computed &&
          named(callee.property, attributeSetters) &&
          first !== undefined &&
          first.type === "Literal" &&
          named(first, popoverAttributes)
        )
          context.report({ node, messageId: "topLayer" });
      },
      AssignmentExpression(node) {
        const target = node.left;
        if (
          target.type === "MemberExpression" &&
          !target.computed &&
          named(target.property, popoverAttributes) &&
          !(
            target.object.type === "MemberExpression" &&
            named(target.object.property, attributeLikeObjects)
          )
        )
          context.report({ node, messageId: "topLayer" });
      },
    };
  },
};

const ADR_0050 = "docs/adr/0050-chunked-work-yields-via-messagechannel.md";

/** A delay of zero: no argument, a literal 0, undefined, or a const or a parameter default that holds one. */
function zeroDelay(context: Context, argument: Node | undefined): boolean {
  if (argument === undefined) return true;
  const value = unwrapped(argument);
  if (value.type === "Literal") return value.value === 0;
  if (
    value.type === "UnaryExpression" &&
    (value.operator === "-" || value.operator === "+")
  )
    return zeroDelay(context, value.argument);
  if (value.type !== "Identifier") return false;
  for (
    let scope = context.sourceCode.getScope(value);
    scope != null;
    scope = scope.upper!
  ) {
    const def = scope.set.get(value.name)?.defs[0];
    if (!def) continue;
    if (def.type === "Parameter") {
      const pattern = def.name.parent;
      return (
        pattern?.type === "AssignmentPattern" &&
        pattern.left === def.name &&
        zeroDelay(context, pattern.right)
      );
    }
    const declarator = def.node;
    return (
      declarator.type === "VariableDeclarator" &&
      declarator.parent?.type === "VariableDeclaration" &&
      declarator.parent.kind === "const" &&
      declarator.init != null &&
      zeroDelay(context, declarator.init)
    );
  }
  return value.name === "undefined";
}

const named = (node: Node, name: string): boolean =>
  (node.type === "Identifier" && node.name === name) ||
  (node.type === "Literal" && node.value === name);

/** scheduler, or scheduler on a window: window.scheduler, globalThis.scheduler, activeWindow.scheduler. */
function isScheduler(node: Node): boolean {
  const value = unwrapped(node);
  if (value.type === "Identifier") return value.name === "scheduler";
  return (
    value.type === "MemberExpression" && named(value.property, "scheduler")
  );
}

export const noTimerYield: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Yield a chunked main-thread loop with the shared MessageChannel yield, not a timer of zero delay or scheduler.yield().",
    },
    messages: {
      timerYield: `Yield with yieldToMain from @zotlit/plugin-kernel/yield-to-main.ts, or let the Effect scheduler of @zotlit/plugin-kernel end the slice ({{what}}): Chromium throttles a timer in a background window to about one a second, and scheduler.yield() starves the timers of other plugins (${ADR_0050}). For a real wait, give the timer its delay.`,
    },
    schema: [],
  },
  create(context) {
    const report = (node: Node, what: string) =>
      context.report({ node, messageId: "timerYield", data: { what } });
    return {
      CallExpression(node) {
        const callee = unwrapped(node.callee);
        const name =
          callee.type === "Identifier"
            ? callee.name
            : callee.type === "MemberExpression" &&
                callee.property.type === "Identifier"
              ? callee.property.name
              : null;
        if (name === "setTimeout") {
          if (zeroDelay(context, node.arguments[1]))
            report(node, "setTimeout with no delay");
        } else if (
          (name === "delay" || name === "sleep") &&
          zeroDelay(context, node.arguments[0])
        )
          report(node, `${name} with no delay`);
      },
      MemberExpression(node) {
        if (named(node.property, "yield") && isScheduler(node.object))
          report(node, "scheduler.yield()");
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || node.init == null) return;
        if (!isScheduler(node.init)) return;
        for (const property of node.id.properties)
          if (property.type === "Property" && named(property.key, "yield"))
            report(property, "scheduler.yield()");
      },
    };
  },
};

/** The globals that Obsidian declares in obsidian.d.ts, such as activeWindow and createEl. */
function obsidianGlobalNames(): ReadonlySet<string> {
  const types = join(
    dirname(createRequire(import.meta.url).resolve("obsidian/package.json")),
    "obsidian.d.ts",
  );
  const text = readFileSync(types, "utf8");
  const start = text.indexOf("declare global {");
  const block = text.slice(start, text.indexOf("\n}", start));
  return new Set(
    [...block.matchAll(/(?<=^ {4}(?:function|let|var|const) )[\w$]+/gmu)].map(
      ([name]) => name,
    ),
  );
}

let obsidianGlobals: ReadonlySet<string> | undefined;
const packages = new Map<string, (PackageZones & { dir: string }) | null>();

function packageOf(dir: string): (PackageZones & { dir: string }) | null {
  const known = packages.get(dir);
  if (known !== undefined) return known;
  const manifest = join(dir, "package.json");
  const up = dirname(dir);
  const found = existsSync(manifest)
    ? {
        dir,
        ...packageZones(
          JSON.parse(readFileSync(manifest, "utf8")) as Parameters<
            typeof packageZones
          >[0],
        ),
      }
    : up === dir
      ? null
      : packageOf(up);
  packages.set(dir, found);
  return found;
}

function zoneOfFile(file: string): FileZone | "none" | undefined {
  if (file.includes(`${sep}node_modules${sep}`)) return undefined;
  const pkg = packageOf(dirname(file));
  return pkg
    ? zoneOfPath(pkg, relative(pkg.dir, file).split(sep).join("/"))
    : undefined;
}

/** Whether the code at `node` runs while its module loads: no function holds it, unless the function is called where it is written. */
function runsAtLoad(node: Node): boolean {
  for (let at = node; at.parent; at = at.parent) {
    const { parent } = at;
    if (
      (at.type === "ArrowFunctionExpression" ||
        at.type === "FunctionExpression" ||
        at.type === "FunctionDeclaration") &&
      !(parent.type === "CallExpression" && parent.callee === at)
    )
      return false;
    if (
      parent.type === "PropertyDefinition" &&
      parent.value === at &&
      !parent.static
    )
      return false;
  }
  return true;
}

export const noObsidianGlobalAtLoad: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a read of an Obsidian global while a Worker or host-free file loads.",
    },
    messages: {
      atLoad:
        "`{{name}}` is an Obsidian global, and this {{zone}} file also loads in {{runsIn}} without Obsidian, such as a Node test or a Web Worker, so the read throws while the module loads. Read it inside the function that needs it, or move the file to an Obsidian zone, such as @zotlit/obsidian-kit or a src/obsidian folder (docs/adr/0087-the-plugin-base-is-three-layered-packages.md).",
    },
    schema: [],
  },
  create(context) {
    const zone = zoneOfFile(context.filename);
    if (
      zone === undefined ||
      zone === "none" ||
      zone === "test-support" ||
      (ZONES[zone].capabilities as readonly string[]).includes("obsidian")
    )
      return {};
    obsidianGlobals ??= obsidianGlobalNames();
    const names = obsidianGlobals;
    const { title, runsIn } = ZONES[zone];
    const report = (node: Node, name: string) =>
      context.report({
        node,
        messageId: "atLoad",
        data: { name, zone: title, runsIn },
      });
    return {
      "Program:exit"() {
        for (const { identifier } of context.sourceCode.scopeManager.globalScope
          ?.through ?? []) {
          const node = identifier as Node;
          if (!runsAtLoad(node)) continue;
          if (names.has(identifier.name)) {
            report(node, identifier.name);
            continue;
          }
          const member = node.parent;
          if (
            WINDOW_OBJECTS.has(identifier.name) &&
            member?.type === "MemberExpression" &&
            member.object === node &&
            !member.computed &&
            member.property.type === "Identifier" &&
            names.has(member.property.name)
          )
            report(member, member.property.name);
        }
      },
    };
  },
};

/** The names of a Window object: the globals of the page, and the `win` or `defaultView` of a node or a document, as `el.win`. */
const SLEEP_HOSTS: ReadonlySet<string> = new Set([
  ...WINDOW_OBJECTS,
  "win",
  "defaultView",
]);

/** The name of the Window object that `node` reads, or undefined for a local binding such as a parameter named window. */
function hostName(context: Context, node: AstNode | undefined) {
  if (node?.type === "Identifier")
    return definitionOf(context, node) === undefined
      ? (node.name as string)
      : undefined;
  return node?.type === "MemberExpression" &&
    !node.computed &&
    node.property?.type === "Identifier"
    ? (node.property.name as string)
    : undefined;
}

const isSleepKey = (node: AstNode | undefined, computed: boolean) =>
  computed
    ? node?.type === "Literal" && node.value === "sleep"
    : node?.type === "Identifier" && node.name === "sleep";

export const noObsidianSleep: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a read of Obsidian's global sleep: sleep with no binding, sleep on window, activeWindow, globalThis, self or the win or defaultView of a node, or sleep taken from one of them.",
    },
    messages: {
      sleep:
        "Obsidian's global sleep is absent in Node and in a Web Worker. Use delay from @zotlit/shared/async for a timed wait, or yieldToMain from @zotlit/plugin-kernel/yield-to-main.ts for a macrotask yield without timer clamping.",
    },
    schema: [],
  },
  create(context) {
    const onHost = (node: AstNode | undefined) =>
      SLEEP_HOSTS.has(hostName(context, node) ?? "");
    return {
      MemberExpression(node) {
        const member = node as AstNode;
        if (
          isSleepKey(member.property, member.computed === true) &&
          onHost(member.object)
        )
          context.report({ node, messageId: "sleep" });
      },
      VariableDeclarator(node) {
        if (
          node.id.type === "ObjectPattern" &&
          node.id.properties.some(
            (property) =>
              property.type === "Property" &&
              isSleepKey(property.key, property.computed),
          ) &&
          onHost(node.init ?? undefined)
        )
          context.report({ node: node.id, messageId: "sleep" });
      },
      "Program:exit"() {
        for (const { identifier } of context.sourceCode.scopeManager.globalScope
          ?.through ?? [])
          if (identifier.name === "sleep")
            context.report({
              node: identifier,
              messageId: "sleep",
            });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-obsidian" },
  rules: {
    "no-cross-window-instanceof": noCrossWindowInstanceof,
    "no-global-resize-observer": noGlobalResizeObserver,
    "no-global-timer": noGlobalTimer,
    "no-html-popover": noHtmlPopover,
    "no-obsidian-global-at-load": noObsidianGlobalAtLoad,
    "no-obsidian-sleep": noObsidianSleep,
    "no-timer-yield": noTimerYield,
  },
};
