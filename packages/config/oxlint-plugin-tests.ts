import type { RuleTester } from "oxlint/plugins-dev";

import { regex } from "@zotlit/config/regex";

import type { Context } from "./oxlint-ast.ts";
import {
  constOf,
  declaredName,
  definitionOf,
  importOf,
  isEffectEntry,
  isWindowMember,
  matchesWorkspaceGlob,
  resolveSource,
} from "./oxlint-ast.ts";
import { isHostClass } from "./oxlint-host-classes.ts";
import { writingOf } from "./oxlint-package-writing.ts";

type Rule = Parameters<RuleTester["run"]>[1];
type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type CallNode = Parameters<NonNullable<Visitor["CallExpression"]>>[0];
type Node =
  | Parameters<NonNullable<Visitor["Literal"]>>[0]
  | Parameters<NonNullable<Visitor["TemplateElement"]>>[0];

const ztClass = /(?<![\w-])zt\\*:(?=\S)/;

const classQuery =
  /classList\.contains\(\s*["'`]zt:|\.zt\\+:|\[class[~*^$|]?=\s*["'`]?zt\\*:/;

function isNamed(context: Context, node: AnyNode, name: string): boolean {
  return declaredName(context, node) === name;
}

function isExpectChain(context: Context, callee: CallNode["callee"]): boolean {
  let at: CallNode["callee"] = callee;
  for (;;) {
    if (at.type === "Identifier") return isNamed(context, at, "expect");
    if (at.type === "MemberExpression") at = at.object;
    else if (at.type === "CallExpression") at = at.callee;
    else return false;
  }
}

function inAssertion(context: Context, node: Node): boolean {
  for (let at: Node["parent"] | null = node.parent; at; at = at.parent)
    if (at.type === "CallExpression" && isExpectChain(context, at.callee))
      return true;
  return false;
}

function inClassListContains(node: Node): boolean {
  const call = node.parent;
  if (call?.type !== "CallExpression" || call.arguments[0] !== node)
    return false;
  const { callee } = call;
  return (
    callee.type === "MemberExpression" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "contains" &&
    callee.object.type === "MemberExpression" &&
    callee.object.property.type === "Identifier" &&
    callee.object.property.name === "classList"
  );
}

const RULE_TESTER_MODULE = "oxlint/plugins-dev";
const RULE_TESTER = "RuleTester";

export const noClassAssertion: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Rejects a zt: utility class in a test assertion, in classList.contains and in a class selector. A string in the cases of a RuleTester run of oxlint/plugins-dev is the input of the rule under test and passes.",
    },
    messages: {
      ztClass:
        "Assert the structure or the state of the element (role, state, data attribute), not its utility classes; a person reviews the look with pnpm ui-diff (policies/ui-testing.md).",
    },
    schema: [],
  },
  create(context) {
    const declared = (
      node: Extract<AnyNode, { type: "Identifier" }>,
    ): AnyNode | undefined => {
      for (
        let scope = context.sourceCode.getScope(node);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(node.name);
        if (variable) return variable.defs[0]?.node;
      }
      return undefined;
    };
    const isRuleTester = (node: AnyNode): boolean => {
      if (node.type !== "Identifier") return false;
      const declaration = declared(node);
      if (
        declaration?.type !== "VariableDeclarator" ||
        declaration.init?.type !== "NewExpression" ||
        declaration.init.callee.type !== "Identifier"
      )
        return false;
      const specifier = declared(declaration.init.callee);
      return (
        specifier?.type === "ImportSpecifier" &&
        specifier.imported.type === "Identifier" &&
        specifier.imported.name === RULE_TESTER &&
        specifier.parent.type === "ImportDeclaration" &&
        specifier.parent.source.value === RULE_TESTER_MODULE
      );
    };
    const inRuleCases = (node: Node): boolean => {
      for (let at: Node["parent"] | null = node.parent; at; at = at.parent)
        if (
          at.type === "CallExpression" &&
          at.callee.type === "MemberExpression" &&
          staticName(at.callee) === "run" &&
          isRuleTester(at.callee.object)
        )
          return true;
      return false;
    };
    const check = (node: Node, text: string) => {
      if (
        (classQuery.test(text) ||
          (ztClass.test(text) &&
            (inClassListContains(node) || inAssertion(context, node)))) &&
        !inRuleCases(node)
      )
        context.report({ node, messageId: "ztClass" });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
        else if ("regex" in node && node.regex != null)
          check(node, node.regex.pattern);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};

type AnyNode = NonNullable<CallNode["parent"]>;

function isArrayFrom(callee: CallNode["callee"]): boolean {
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "Array" &&
    staticName(callee) === "from"
  );
}

function isClassAttribute(node: CallNode): boolean {
  const [name] = node.arguments;
  return (
    node.callee.type === "MemberExpression" &&
    staticName(node.callee) === "getAttribute" &&
    name?.type === "Literal" &&
    name.value === "class"
  );
}

const selectorMethods = new Set([
  "querySelector",
  "querySelectorAll",
  "closest",
  "matches",
]);

const THEME_HOOK_MODULE = "/plugin-kernel/src/theme-hooks.ts";
const THEME_HOOK_REGISTRY = "themeHook";
const THEME_HOOK_CLASS = "__theme_hook__";

type IsThemeHook = (node: AnyNode | undefined) => boolean;

function selectorText(
  node: AnyNode | undefined,
  isThemeHook: IsThemeHook,
): string {
  if (node?.type === "Literal")
    return typeof node.value === "string" ? node.value : "x";
  if (node?.type === "TemplateLiteral")
    return node.quasis
      .map(
        (part, index) =>
          (part.value.cooked ?? part.value.raw) +
          (index < node.expressions.length
            ? selectorText(node.expressions[index], isThemeHook)
            : ""),
      )
      .join("");
  if (node?.type === "BinaryExpression" && node.operator === "+")
    return (
      selectorText(node.left, isThemeHook) +
      selectorText(node.right, isThemeHook)
    );
  return isThemeHook(node) ? THEME_HOOK_CLASS : "x";
}

function isClassSelector(text: string): boolean {
  if (/\[\s*class\s*[\]~*^$|=]/.test(text)) return true;
  const bare = text.replaceAll(/"[^"]*"|'[^']*'|\[[^\]]*\]/g, "");
  return [...bare.matchAll(regex("\\.((?:\\\\.|[\\w-])+)", "g"))].some(
    ([, name = ""]) =>
      name !== THEME_HOOK_CLASS && !isHostClass(name.replaceAll("\\", "")),
  );
}

function isClassQuery(node: CallNode, isThemeHook: IsThemeHook): boolean {
  return (
    node.callee.type === "MemberExpression" &&
    selectorMethods.has(staticName(node.callee) ?? "") &&
    isClassSelector(selectorText(node.arguments[0], isThemeHook))
  );
}

function hookArguments(
  call: AnyNode | null | undefined,
  callee: AnyNode,
  isThemeHook: IsThemeHook,
): boolean {
  return (
    call?.type === "CallExpression" &&
    call.callee === callee &&
    call.arguments.length > 0 &&
    call.arguments.every((argument) => isThemeHook(argument))
  );
}

function assertsThemeHook(
  context: Context,
  node: AnyNode,
  isThemeHook: IsThemeHook,
): boolean {
  const { parent } = node;
  if (parent?.type === "MemberExpression" && parent.object === node)
    return (
      staticName(parent) === "contains" &&
      hookArguments(parent.parent, parent, isThemeHook)
    );
  if (
    parent?.type !== "CallExpression" ||
    parent.callee.type !== "Identifier" ||
    !isNamed(context, parent.callee, "expect") ||
    parent.arguments[0] !== node
  )
    return false;
  for (
    let from: AnyNode = parent, at = parent.parent;
    at?.type === "MemberExpression" && at.object === from;
    from = at, at = at.parent
  )
    if (hookArguments(at.parent, at, isThemeHook)) return true;
  return false;
}

export const noMarkupAssertion: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Rejects an assertion in a unit test on an element's classes: classList, className, the class attribute, and a selector by a class that Obsidian or CodeMirror does not own. A class read from the themeHook registry of the kernel passes in a selector, in classList.contains and as the value a classList or className assertion expects.",
    },
    messages: {
      markup:
        "Assert the structure or the state of the element (role, state, data attribute, link), not its classes; find it by role or data attribute, or by a class that Obsidian or CodeMirror owns. {{insteadOfHookString}} (policies/ui-testing.md).",
    },
    schema: [],
  },
  create(context) {
    const { insteadOfHookString } = writingOf(context);
    const declared = (
      node: Extract<AnyNode, { type: "Identifier" }>,
    ): AnyNode | undefined => {
      for (
        let scope = context.sourceCode.getScope(node);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(node.name);
        if (variable) return variable.defs[0]?.node;
      }
      return undefined;
    };
    const isThemeHook = (
      node: AnyNode | undefined,
      seen = new Set<AnyNode>(),
    ): boolean => {
      if (node?.type === "MemberExpression") {
        if (node.computed || node.object.type !== "Identifier") return false;
        const specifier = declared(node.object);
        return (
          specifier?.type === "ImportSpecifier" &&
          specifier.imported.type === "Identifier" &&
          specifier.imported.name === THEME_HOOK_REGISTRY &&
          specifier.parent.type === "ImportDeclaration" &&
          resolveSource(
            specifier.parent.source.value,
            context.filename,
          ).endsWith(THEME_HOOK_MODULE)
        );
      }
      if (node?.type !== "Identifier") return false;
      const declaration = declared(node);
      if (
        declaration?.type !== "VariableDeclarator" ||
        declaration.parent.type !== "VariableDeclaration" ||
        declaration.parent.kind !== "const" ||
        seen.has(declaration)
      )
        return false;
      seen.add(declaration);
      return isThemeHook(declaration.init ?? undefined, seen);
    };
    const asserted = (node: AnyNode, seen = new Set<AnyNode>()): boolean => {
      let direct = true;
      for (let from = node, at = node.parent; at; from = at, at = at.parent) {
        if (at.type === "CallExpression") {
          if (isExpectChain(context, at.callee)) return true;
          if (
            direct &&
            at.arguments.includes(from as never) &&
            !isArrayFrom(at.callee)
          )
            return false;
        } else if (at.type === "VariableDeclarator" && at.init === from) {
          if (seen.has(at)) return false;
          seen.add(at);
          return context.sourceCode
            .getDeclaredVariables(at)
            .some((variable) =>
              variable.references.some(
                (reference) =>
                  !reference.init && asserted(reference.identifier, seen),
              ),
            );
        } else if (
          at.type === "ArrowFunctionExpression" ||
          at.type === "FunctionExpression"
        )
          direct = false;
        else if (
          direct &&
          at.type.endsWith("Statement") &&
          at.type !== "ReturnStatement" &&
          at.type !== "BlockStatement"
        )
          return false;
      }
      return false;
    };
    return {
      CallExpression(node) {
        if (
          (isClassAttribute(node) || isClassQuery(node, isThemeHook)) &&
          asserted(node)
        )
          context.report({
            node,
            messageId: "markup",
            data: { insteadOfHookString },
          });
      },
      MemberExpression(node) {
        const name = staticName(node);
        if (
          (name === "className" || name === "classList") &&
          !assertsThemeHook(context, node, isThemeHook) &&
          asserted(node)
        )
          context.report({
            node,
            messageId: "markup",
            data: { insteadOfHookString },
          });
      },
    };
  },
};

function pathFragments(
  node: NonNullable<CallNode["parent"]> | undefined,
): string[] {
  if (!node) return [];
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? [node.value] : [];
    case "TemplateLiteral":
      return [
        ...node.quasis.map((part) => part.value.cooked ?? part.value.raw),
        ...node.expressions.flatMap(pathFragments),
      ];
    case "CallExpression":
    case "NewExpression":
      return node.arguments.flatMap(pathFragments);
    case "BinaryExpression":
      return [...pathFragments(node.left), ...pathFragments(node.right)];
    case "ConditionalExpression":
      return [
        ...pathFragments(node.consequent),
        ...pathFragments(node.alternate),
      ];
    case "ArrayExpression":
      return node.elements.flatMap((element) =>
        pathFragments(element ?? undefined),
      );
    default:
      return [];
  }
}

const sourceExtensions = new Set([
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "mjs",
  "cjs",
  "yml",
  "yaml",
  "md",
  "mdx",
  "css",
]);
const fixtureDirectories = new Set([
  "fixtures",
  "__fixtures__",
  "test-fixtures",
  "__snapshots__",
]);
const outputDirectories = new Set([".scratch"]);

function isSourceFile(path: string): boolean {
  const name = path.split("/").at(-1) ?? "";
  return (
    [...sourceExtensions].some((extension) => name.endsWith(`.${extension}`)) ||
    name === "package.json" ||
    name === "turbo.json" ||
    (name.startsWith("tsconfig") && name.endsWith(".json"))
  );
}

interface PathRead {
  repository: boolean;
  parts: string[];
}

const UNTRACED: PathRead = { repository: false, parts: [] };
const pathCalls = new Set([
  "join",
  "resolve",
  "normalize",
  "dirname",
  "fileURLToPath",
]);
const modulePaths = new Set(["dirname", "filename", "url"]);
const moduleGlobals = new Set(["__dirname", "__filename"]);
const rootHelpers = new Set(["getWorkspaceRoot", "getPackageRoot"]);
const ROOT_HELPER_MODULE = "/scripts/lib/package-roots.ts";
const RAW_QUERY = "?raw";
const shippedInput =
  /\/packages\/templates\/defaults\/[^/]+\.(?:eta|liquid)$|\/assets\/logo\/[^/]+\.svg$|\.css$/;
const rootedElsewhere = /^(?:[/\\]|[a-z][a-z\d+.-]*:)/i;

function resolvesModule(callee: CallNode["callee"]): boolean {
  return (
    callee.type === "MemberExpression" &&
    (callee.object.type === "MetaProperty" ||
      (callee.object.type === "Identifier" && callee.object.name === "require"))
  );
}

function isSourceRead({ repository, parts }: PathRead): boolean {
  if (!repository) return false;
  const paths = parts.map((part) => part.replaceAll("\\", "/"));
  return (
    paths.some(isSourceFile) &&
    !paths.some((path) =>
      path
        .split("/")
        .some(
          (directory) =>
            fixtureDirectories.has(directory) ||
            outputDirectories.has(directory),
        ),
    )
  );
}

export const noSourceText: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects a test that reads a repository source file as text: a read by a path that starts in the repository, and a ?raw import of a file other than a shipped asset: a default template, a brand SVG or a stylesheet.",
    },
    schema: [],
    messages: {
      sourceText:
        "Test the behavior a file produces, or enforce its static rules with lint or types; use fixtures for test data, or a ?raw import of a shipped asset: a default template, a brand SVG or a stylesheet.",
    },
  },
  create(context) {
    const declared = (
      node: Extract<AnyNode, { type: "Identifier" }>,
    ): AnyNode | undefined => {
      for (
        let scope = context.sourceCode.getScope(node);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(node.name);
        if (variable) return variable.defs[0]?.node;
      }
      return undefined;
    };
    const isRootHelper = (callee: CallNode["callee"]): boolean => {
      if (callee.type !== "Identifier") return false;
      const specifier = declared(callee);
      return (
        specifier?.type === "ImportSpecifier" &&
        specifier.imported.type === "Identifier" &&
        rootHelpers.has(specifier.imported.name) &&
        specifier.parent.type === "ImportDeclaration" &&
        resolveSource(specifier.parent.source.value, context.filename).endsWith(
          ROOT_HELPER_MODULE,
        )
      );
    };
    const trace = (
      node: AnyNode | undefined,
      seen = new Set<AnyNode>(),
    ): PathRead => {
      if (!node || seen.has(node)) return UNTRACED;
      seen.add(node);
      const all = (nodes: readonly (AnyNode | null)[]) =>
        nodes.flatMap((each) => trace(each ?? undefined, seen).parts);
      switch (node.type) {
        case "Literal":
          return typeof node.value === "string"
            ? {
                repository: !rootedElsewhere.test(node.value),
                parts: [node.value],
              }
            : UNTRACED;
        case "TemplateLiteral": {
          const head = node.quasis[0]?.value;
          const text = head?.cooked ?? head?.raw ?? "";
          const first = node.expressions[0];
          const start = text === "" && first ? trace(first, seen) : undefined;
          return {
            repository: start?.repository ?? !rootedElsewhere.test(text),
            parts: [
              ...node.quasis.map((part) => part.value.cooked ?? part.value.raw),
              ...(start?.parts ?? []),
              ...all(node.expressions.slice(start ? 1 : 0)),
            ],
          };
        }
        case "BinaryExpression": {
          if (node.operator !== "+") return UNTRACED;
          const left = trace(node.left, seen);
          return {
            repository: left.repository,
            parts: [...left.parts, ...trace(node.right, seen).parts],
          };
        }
        case "MemberExpression":
          return node.object.type === "MetaProperty" &&
            modulePaths.has(staticName(node) ?? "")
            ? { repository: true, parts: [] }
            : UNTRACED;
        case "Identifier": {
          if (moduleGlobals.has(node.name))
            return { repository: true, parts: [] };
          const declaration = declared(node);
          return declaration?.type === "VariableDeclarator" &&
            declaration.id.type === "Identifier" &&
            declaration.parent.type === "VariableDeclaration" &&
            declaration.parent.kind === "const"
            ? trace(declaration.init ?? undefined, seen)
            : UNTRACED;
        }
        case "AwaitExpression":
          return trace(node.argument, seen);
        case "TSAsExpression":
        case "TSSatisfiesExpression":
        case "TSNonNullExpression":
          return trace(node.expression, seen);
        case "NewExpression": {
          if (node.callee.type !== "Identifier" || node.callee.name !== "URL")
            return UNTRACED;
          const [target, base] = node.arguments;
          const from = trace(base ?? target, seen);
          return {
            repository: from.repository,
            parts: [...from.parts, ...(base ? all([target ?? null]) : [])],
          };
        }
        case "CallExpression": {
          const [first, ...rest] = node.arguments;
          if (isRootHelper(node.callee))
            return { repository: trace(first, seen).repository, parts: [] };
          if (
            node.callee.type === "MemberExpression" &&
            node.callee.object.type === "Identifier" &&
            node.callee.object.name === "process" &&
            staticName(node.callee) === "cwd"
          )
            return { repository: true, parts: [] };
          if (
            !pathCalls.has(calledName(node) ?? "") ||
            resolvesModule(node.callee)
          )
            return UNTRACED;
          const start = trace(first, seen);
          return {
            repository: start.repository,
            parts: [...start.parts, ...all(rest)],
          };
        }
        default:
          return UNTRACED;
      }
    };
    const reads = (node: AnyNode | undefined): PathRead[] =>
      node?.type === "ConditionalExpression"
        ? [...reads(node.consequent), ...reads(node.alternate)]
        : [trace(node)];
    return {
      CallExpression(node) {
        const name = calledName(node);
        if (name !== "readFile" && name !== "readFileSync") return;
        if (reads(node.arguments[0]).some(isSourceRead))
          context.report({ node, messageId: "sourceText" });
      },
      ImportDeclaration(node) {
        const source = node.source.value;
        if (
          source.endsWith(RAW_QUERY) &&
          !shippedInput.test(
            resolveSource(source.slice(0, -RAW_QUERY.length), context.filename),
          )
        )
          context.report({ node, messageId: "sourceText" });
      },
    };
  },
};

function staticName(
  node: Extract<CallNode["callee"], { type: "MemberExpression" }>,
): string | undefined {
  if (!node.computed && node.property.type === "Identifier")
    return node.property.name;
  if (
    node.computed &&
    node.property.type === "Literal" &&
    typeof node.property.value === "string"
  )
    return node.property.value;
  return undefined;
}

export const noInternalMock: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Rejects a vi.mock or vi.doMock of a repository module.",
    },
    schema: [],
    messages: {
      internalMock:
        "Run repository modules for real; mock process, network and OS boundaries and assert outputs and effects. Give the code its boundary as an argument or a service, so that the test can give another.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== "MemberExpression" ||
          callee.object.type !== "Identifier" ||
          !isNamed(context, callee.object, "vi")
        )
          return;
        const name = staticName(callee);
        if (name !== "mock" && name !== "doMock") return;
        const argument = node.arguments[0];
        const specifier =
          argument?.type === "ImportExpression" ? argument.source : argument;
        const parts =
          specifier?.type === "Literal" && typeof specifier.value === "string"
            ? [specifier.value]
            : specifier?.type === "TemplateLiteral" &&
                specifier.expressions.length === 0
              ? pathFragments(specifier)
              : [];
        if (
          parts.some(
            (part) =>
              part.startsWith(".") ||
              part.startsWith("#") ||
              part.startsWith("@zotlit/"),
          )
        )
          context.report({ node, messageId: "internalMock" });
      },
    };
  },
};

/** The functions that send their second argument to the page; no-eval-capture checks that argument at each call. */
const pageTransports = new Set(["obRun", "obRunUntil", "readQueryViewUntil"]);

export const noEvalCapture: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep serialized page callbacks self-contained: a callback of obRun, obRunUntil or readQueryViewUntil, and any function that code turns into source with toString, captures no binding of the host module.",
    },
    schema: [],
    messages: {
      capture:
        "Pass '{{name}}' through args; a serialized page callback cannot capture host bindings.",
      callback:
        "Use an arrow or function expression for a serialized page callback. In place of a helper that only forwards a callback, call obRun at each place; a new transport is a function declaration that takes the callback as its second parameter and has its name in pageTransports (packages/config/oxlint-plugin-tests.ts).",
      thisValue:
        "Use the callback context instead of this in serialized page code.",
    },
  },
  create(context) {
    const callbacks = new Set<AnyNode>();
    /** Functions that other code turns into source with toString, whose this is the caller's to bind. */
    const serialized = new Set<AnyNode>();
    const thisNodes: AnyNode[] = [];
    function variableOf(node: AnyNode) {
      if (node.type !== "Identifier") return undefined;
      for (
        let scope = context.sourceCode.getScope(node);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(node.name);
        if (variable) return variable;
      }
      return undefined;
    }
    function resolve(node: AnyNode, seen = new Set<AnyNode>()): AnyNode {
      if (seen.has(node)) return node;
      seen.add(node);
      const definition = variableOf(node)?.defs[0];
      // The node of a parameter is the function that takes it, which is not its value.
      if (!definition || definition.type === "Parameter") return node;
      const declaration = definition.node;
      return declaration.type === "VariableDeclarator" && declaration.init
        ? resolve(declaration.init, seen)
        : declaration;
    }
    /** Whether a transport passes on its own callback, which this rule checks where the transport is called. */
    function isForwarded(argument: AnyNode): boolean {
      const variable = variableOf(argument);
      const definition = variable?.defs[0];
      return (
        definition?.type === "Parameter" &&
        definition.node.type === "FunctionDeclaration" &&
        pageTransports.has(definition.node.id?.name ?? "") &&
        definition.node.params[1] === definition.name &&
        variable!.references.every((reference) => !reference.isWrite())
      );
    }
    function serialize(node: AnyNode | undefined) {
      if (!node) return;
      const source = resolve(node);
      if (
        source.type === "ArrowFunctionExpression" ||
        source.type === "FunctionExpression" ||
        source.type === "FunctionDeclaration"
      )
        serialized.add(source);
    }
    return {
      TemplateLiteral(node) {
        for (const expression of node.expressions) serialize(expression);
      },
      CallExpression(node) {
        const name =
          node.callee.type === "Identifier"
            ? node.callee.name
            : node.callee.type === "MemberExpression"
              ? staticName(node.callee)
              : undefined;
        if (
          name === "toString" &&
          node.arguments.length === 0 &&
          node.callee.type === "MemberExpression"
        )
          return serialize(node.callee.object);
        if (name === "String" && node.callee.type === "Identifier")
          return serialize(node.arguments[0]);
        if (!pageTransports.has(name ?? "")) return;
        const argument = node.arguments[1];
        if (!argument || isForwarded(argument)) return;
        const callback = resolve(argument);
        if (
          callback.type !== "ArrowFunctionExpression" &&
          callback.type !== "FunctionExpression"
        ) {
          context.report({ node: argument, messageId: "callback" });
          return;
        }
        callbacks.add(callback);
      },
      ThisExpression(node) {
        thisNodes.push(node);
      },
      "Program:exit"() {
        const captured = new Set<AnyNode>();
        for (const callback of [...callbacks, ...serialized]) {
          const scope = context.sourceCode.getScope(callback);
          for (const reference of scope.through) {
            if (captured.has(reference.identifier)) continue;
            if ("isValueReference" in reference && !reference.isValueReference)
              continue;
            if (reference.identifier.parent?.type === "TSTypeQuery") continue;
            if (!reference.resolved || reference.resolved.defs.length === 0)
              continue;
            if (
              reference.resolved.defs.some(
                (definition) => definition.node === callback,
              )
            )
              continue;
            captured.add(reference.identifier);
            context.report({
              node: reference.identifier,
              messageId: "capture",
              data: { name: reference.identifier.name },
            });
          }
          if (!callbacks.has(callback)) continue;
          for (const node of thisNodes) {
            for (let at: AnyNode | null = node; at; at = at.parent) {
              if (at === callback) {
                context.report({ node, messageId: "thisValue" });
                break;
              }
              if (
                at.type === "FunctionExpression" ||
                at.type === "FunctionDeclaration"
              )
                break;
            }
          }
        }
      },
    };
  },
};

const sideLeafCalls = new Set(["getRightLeaf", "getLeftLeaf"]);
const pressCalls = new Set([
  "press",
  "pick",
  "tap",
  "fire",
  "click",
  "dblclick",
]);
const pointerEvents = new Set(["PointerEvent", "MouseEvent"]);
const cdpPointerInput = new Set<unknown>([
  "Input.dispatchMouseEvent",
  "Input.dispatchTouchEvent",
]);

/** Reports the first press after an eval reveals a sidebar leaf when no page.stands call comes between them. */
export const noPressBeforeStands: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects a press, click, tap, pointer event or CDP mouse or touch input in a serialized page callback after it reveals a sidebar leaf (revealLeaf or setViewState on a leaf from getRightLeaf or getLeftLeaf, or ensureSideLeaf with reveal) when no stands call comes between the reveal and the first press.",
    },
    schema: [],
    messages: {
      press:
        "Await page.stands(el, what) on the element before this first press after the sidebar reveal: the sidebar opens over an animation, and a press during it reads the element at its old place (packages/e2e/policies/sidebar-reveal.md).",
    },
  },
  create(context) {
    const callbacks: AnyNode[] = [];
    const calls: CallNode[] = [];
    function init(node: AnyNode): AnyNode | undefined {
      if (node.type !== "Identifier") return undefined;
      for (
        let scope = context.sourceCode.getScope(node);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(node.name);
        if (!variable) continue;
        const declaration = variable.defs[0]?.node;
        return declaration?.type === "VariableDeclarator"
          ? (declaration.init ?? undefined)
          : undefined;
      }
      return undefined;
    }
    function isSideLeaf(
      node: AnyNode | undefined,
      seen = new Set<AnyNode>(),
    ): boolean {
      if (!node || seen.has(node)) return false;
      seen.add(node);
      switch (node.type) {
        case "TSNonNullExpression":
        case "TSAsExpression":
        case "AwaitExpression":
        case "ParenthesizedExpression":
          return isSideLeaf(
            (node as { expression?: AnyNode; argument?: AnyNode }).expression ??
              (node as { argument?: AnyNode }).argument,
            seen,
          );
        case "Identifier":
          return isSideLeaf(init(node), seen);
        case "CallExpression":
          return (
            sideLeafCalls.has(calledName(node) ?? "") ||
            (calledName(node) === "adopt" &&
              isSideLeaf(node.arguments[0], seen))
          );
        default:
          return false;
      }
    }
    function reveals(node: CallNode): boolean {
      const name = calledName(node);
      if (name === "revealLeaf") return isSideLeaf(node.arguments[0]);
      if (name === "ensureSideLeaf") {
        const options = node.arguments[2];
        return (
          options?.type === "ObjectExpression" &&
          options.properties.some(
            (property) =>
              property.type === "Property" &&
              property.key.type === "Identifier" &&
              property.key.name === "reveal" &&
              !(
                property.value.type === "Literal" &&
                property.value.value === false
              ),
          )
        );
      }
      return (
        name === "setViewState" &&
        node.callee.type === "MemberExpression" &&
        isSideLeaf(node.callee.object)
      );
    }
    /** Whether CDP input goes to a fixed point, such as the pointer parked at (1, 1), and not to a position read from an element. */
    function fixedPoint(params: CallNode["arguments"][number] | undefined) {
      if (params?.type !== "ObjectExpression") return false;
      const x = params.properties.find(
        (property) =>
          property.type === "Property" &&
          property.key.type === "Identifier" &&
          property.key.name === "x",
      );
      return x?.type === "Property" && x.value.type === "Literal";
    }
    function presses(node: CallNode): boolean {
      const name = calledName(node);
      if (pressCalls.has(name ?? "")) return true;
      const [event] = node.arguments;
      if (event?.type === "Literal")
        return (
          cdpPointerInput.has(event.value) && !fixedPoint(node.arguments[1])
        );
      return (
        name === "dispatchEvent" &&
        event?.type === "NewExpression" &&
        event.callee.type === "Identifier" &&
        pointerEvents.has(event.callee.name)
      );
    }
    const within = (node: AnyNode, callback: AnyNode) => {
      for (let at: AnyNode | null = node; at; at = at.parent)
        if (at === callback) return true;
      return false;
    };
    return {
      CallExpression(node) {
        calls.push(node);
        if (!pageTransports.has(calledName(node) ?? "")) return;
        const callback = node.arguments[1];
        if (
          callback?.type === "ArrowFunctionExpression" ||
          callback?.type === "FunctionExpression"
        )
          callbacks.push(callback);
      },
      "Program:exit"() {
        for (const callback of callbacks) {
          const inside = calls
            .filter((call) => within(call, callback))
            // A call acts once its arguments are evaluated, so a call ends after the calls inside its arguments.
            .sort((a, b) => a.end - b.end);
          let revealed = false;
          for (const call of inside) {
            if (reveals(call)) revealed = true;
            else if (!revealed) continue;
            else if (calledName(call) === "stands") revealed = false;
            else if (presses(call)) {
              context.report({ node: call, messageId: "press" });
              revealed = false;
            }
          }
        }
      },
    };
  },
};

const timerCalls = new Set([
  "setTimeout",
  "setImmediate",
  "queueMicrotask",
  "requestAnimationFrame",
  "nextTick",
]);
/**
 * The modules that export a sleep, with the names of their sleeps ("*" when each export sleeps).
 * A test imports its sleep from one of them; add a new shared sleep here.
 */
function sleepExports(source: unknown): "*" | readonly string[] | undefined {
  if (typeof source !== "string") return undefined;
  if (source === "timers/promises" || source === "node:timers/promises")
    return "*";
  if (source === "@zotlit/shared/async") return ["delay"];
  if (source === "zx") return ["sleep"];
  if (/(?:^|[/#])test\/reader(?:\.ts)?$/.test(source)) return ["pause"];
  return undefined;
}
const caseCalls = new Set([
  "it",
  "test",
  "describe",
  "beforeEach",
  "afterEach",
  "beforeAll",
  "afterAll",
]);

function rootName(node: AnyNode): string | undefined {
  let at: AnyNode = node;
  for (;;) {
    if (at.type === "Identifier") return at.name;
    if (at.type === "MemberExpression") at = at.object as AnyNode;
    else if (at.type === "CallExpression") at = at.callee as AnyNode;
    else return undefined;
  }
}

/** Rejects an awaited fixed sleep or microtask flush in a test case or a helper of the test file. */
export const noFixedWait: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects, in a test case, a hook, a helper of the file or a page callback of obRun, obRunUntil or readQueryViewUntil, an await of a promise that a timer resolves (setTimeout, setImmediate, queueMicrotask, requestAnimationFrame, process.nextTick or timers/promises), of page.waitForTimeout of Playwright, of a sleep that a module of the repository exports (delay of @zotlit/shared/async, sleep of zx, pause of the pdf-reader test helpers), of the global sleep of Obsidian (sleep with no binding, or sleep on window, activeWindow, globalThis or self) or of a helper of the file that returns one, and a counted microtask flush or frame: an await of Promise.resolve() or of one requestAnimationFrame beside another one or in a loop that only counts. One await of Promise.resolve() passes, since it runs after the microtasks queued before it, and one frame passes, since the next frame is a browser event; a frame requested inside a frame counts frames. A wait in a loop that leaves on a condition other than its count polls and passes, a wait inside a fake passes, and a timer sleep passes in a file that calls vi.useFakeTimers. A page callback that tests a delay of the product or watches a window in which nothing may happen calls page.observeFor.",
    },
    messages: {
      wait: "Await the signal of the operation: its promise, an event, a Deferred or a callback of the fake. When the operation gives no signal, poll the asserted value with obRunUntil or page.until in a journey, and with vi.waitFor or expect.poll in a Node test, not on a simulated DOM. A fixed sleep, a counted microtask flush or counted frames pass or fail by timing (policies/test-timing.md).",
    },
    schema: [],
  },
  create(context) {
    const timerImports = new Set<string>();
    let fakeTimers = false;
    const waits: AnyNode[] = [];
    function variableInit(node: AnyNode): AnyNode | undefined {
      if (node.type !== "Identifier") return undefined;
      for (
        let scope = context.sourceCode.getScope(node);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(node.name);
        if (!variable) continue;
        const declaration = variable.defs[0]?.node;
        if (declaration?.type === "FunctionDeclaration") return declaration;
        return declaration?.type === "VariableDeclarator"
          ? (declaration.init ?? undefined)
          : undefined;
      }
      return undefined;
    }
    function declared(node: Extract<AnyNode, { type: "Identifier" }>) {
      for (
        let scope = context.sourceCode.getScope(node);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(node.name);
        if (variable && variable.defs.length > 0) return true;
      }
      return false;
    }
    function returned(fn: AnyNode): AnyNode | undefined {
      if (
        fn.type !== "ArrowFunctionExpression" &&
        fn.type !== "FunctionExpression" &&
        fn.type !== "FunctionDeclaration"
      )
        return undefined;
      const { body } = fn;
      if (!body) return undefined;
      if (body.type !== "BlockStatement") return body;
      const last = body.body.at(-1);
      return last?.type === "ReturnStatement"
        ? (last.argument ?? undefined)
        : undefined;
    }
    /** "timer" for a promise that a timer resolves, "flush" for an already resolved one. */
    function waitKind(
      node: AnyNode | undefined,
      seen = new Set<AnyNode>(),
    ): "timer" | "flush" | undefined {
      if (!node || seen.has(node)) return undefined;
      seen.add(node);
      if (node.type === "NewExpression") {
        const executor = node.arguments[0] as AnyNode | undefined;
        if (
          node.callee.type !== "Identifier" ||
          node.callee.name !== "Promise" ||
          !executor ||
          (executor.type !== "ArrowFunctionExpression" &&
            executor.type !== "FunctionExpression")
        )
          return undefined;
        const block = executor.body;
        const [only] = block?.type === "BlockStatement" ? block.body : [];
        const body =
          block?.type === "BlockStatement"
            ? block.body.length === 1 && only?.type === "ExpressionStatement"
              ? (only.expression as AnyNode)
              : undefined
            : ((block as AnyNode | null) ?? undefined);
        if (body?.type !== "CallExpression") return undefined;
        const timer = calledName(body) ?? "";
        if (!timerCalls.has(timer)) return undefined;
        // One frame passes like one flush: the next frame is a browser event. A frame inside a frame counts frames.
        return timer === "requestAnimationFrame" &&
          !body.arguments.some((argument) => callsFrame(argument))
          ? "flush"
          : "timer";
      }
      if (node.type !== "CallExpression") return undefined;
      const { callee } = node;
      if (
        callee.type === "MemberExpression" &&
        callee.object.type === "Identifier" &&
        callee.object.name === "Promise" &&
        staticName(callee) === "resolve"
      )
        return "flush";
      if (callee.type === "Identifier" && timerImports.has(callee.name))
        return "timer";
      // The global sleep of Obsidian, called bare or on a window object.
      if (
        callee.type === "Identifier" &&
        callee.name === "sleep" &&
        !declared(callee)
      )
        return "timer";
      if (isWindowMember(callee, "sleep")) return "timer";
      if (
        callee.type === "MemberExpression" &&
        staticName(callee) === "waitForTimeout"
      )
        return "timer";
      if (
        callee.type === "MemberExpression" &&
        callee.object.type === "Identifier" &&
        timerImports.has(callee.object.name)
      )
        return "timer";
      const helper =
        callee.type === "Identifier" ? variableInit(callee) : undefined;
      return helper ? waitKind(returned(helper), seen) : undefined;
    }
    function enclosing(node: AnyNode): AnyNode | null {
      let fn: AnyNode | null = node.parent;
      while (
        fn &&
        fn.type !== "ArrowFunctionExpression" &&
        fn.type !== "FunctionExpression" &&
        fn.type !== "FunctionDeclaration"
      )
        fn = fn.parent;
      return fn;
    }
    /** Whether the function is a case, a hook, a suite body or a callback that a page transport runs in the page. */
    function caseBody(fn: AnyNode): boolean {
      const holder = fn.parent;
      return (
        holder?.type === "CallExpression" &&
        holder.callee !== fn &&
        (caseCalls.has(rootName(holder.callee) ?? "") ||
          pageTransports.has(calledName(holder) ?? ""))
      );
    }
    /** Whether the wait runs in a case, a hook, or a helper that the file or a case declares, and not in a fake. */
    function inTestCode(node: AnyNode): boolean {
      const fn = enclosing(node);
      if (!fn || caseBody(fn)) return true;
      if (
        fn.type !== "FunctionDeclaration" &&
        fn.parent?.type !== "VariableDeclarator"
      )
        return false;
      const outer = enclosing(fn);
      return !outer || caseBody(outer);
    }
    /** The loop that holds the wait: a poll leaves on a condition other than its count. */
    function loop(node: AnyNode): "poll" | "counted" | undefined {
      for (let at: AnyNode | null = node.parent; at; at = at.parent) {
        if (
          at.type === "ArrowFunctionExpression" ||
          at.type === "FunctionExpression" ||
          at.type === "FunctionDeclaration"
        )
          return undefined;
        if (
          at.type === "WhileStatement" ||
          at.type === "DoWhileStatement" ||
          at.type === "ForStatement"
        ) {
          const { test } = at;
          const counted =
            test?.type === "BinaryExpression" &&
            test.left.type === "Identifier" &&
            (test.right.type === "Literal" || test.right.type === "Identifier");
          return counted && !leaves(at.body) ? "counted" : "poll";
        }
      }
      return undefined;
    }
    /** Whether the statement before the wait awaits a flush too, which counts microtask turns. */
    function afterFlush(node: AnyNode): boolean {
      const statement = node.parent;
      const block = statement?.parent;
      if (
        statement?.type !== "ExpressionStatement" ||
        (block?.type !== "BlockStatement" && block?.type !== "Program")
      )
        return false;
      const before = block.body[block.body.indexOf(statement) - 1];
      return (
        before?.type === "ExpressionStatement" &&
        before.expression.type === "AwaitExpression" &&
        waitKind(before.expression.argument) === "flush"
      );
    }
    function leaves(node: AnyNode | null | undefined): boolean {
      if (!node || typeof node !== "object") return false;
      if (node.type === "ReturnStatement" || node.type === "BreakStatement")
        return true;
      if (
        node.type === "ArrowFunctionExpression" ||
        node.type === "FunctionExpression" ||
        node.type === "FunctionDeclaration"
      )
        return false;
      return Object.entries(node).some(
        ([key, value]) =>
          key !== "parent" &&
          (Array.isArray(value)
            ? value.some((item) => leaves(item as AnyNode))
            : typeof value === "object" &&
              value !== null &&
              "type" in value &&
              leaves(value as AnyNode)),
      );
    }
    return {
      ImportDeclaration(node) {
        const names = sleepExports(node.source.value);
        if (names === undefined) return;
        for (const specifier of node.specifiers) {
          const imported =
            specifier.type !== "ImportSpecifier"
              ? undefined
              : specifier.imported.type === "Identifier"
                ? specifier.imported.name
                : String(specifier.imported.value);
          if (names === "*" || (imported && names.includes(imported)))
            timerImports.add(specifier.local.name);
        }
      },
      CallExpression(node) {
        if (
          node.callee.type === "MemberExpression" &&
          rootName(node.callee) === "vi" &&
          staticName(node.callee) === "useFakeTimers"
        )
          fakeTimers = true;
      },
      AwaitExpression(node) {
        waits.push(node);
      },
      "Program:exit"() {
        const found: { node: AnyNode }[] = [];
        for (const node of waits) {
          if (node.type !== "AwaitExpression") continue;
          const kind = waitKind(node.argument);
          if (!kind || !inTestCode(node)) continue;
          const holder = loop(node);
          const fixed =
            kind === "timer"
              ? !fakeTimers && holder !== "poll"
              : holder === "counted" || afterFlush(node);
          if (fixed) found.push({ node });
        }
        for (const { node } of found)
          context.report({ node, messageId: "wait" });
      },
    };
  },
};

const pollCalls = new Set(["obRunUntil", "readQueryViewUntil"]);

/** Whether the node holds a call of requestAnimationFrame. */
function callsFrame(node: AnyNode): boolean {
  if (
    node.type === "CallExpression" &&
    calledName(node) === "requestAnimationFrame"
  )
    return true;
  return Object.entries(node).some(
    ([key, value]) =>
      key !== "parent" &&
      (Array.isArray(value)
        ? value.some(
            (item) =>
              typeof item === "object" &&
              item !== null &&
              "type" in item &&
              callsFrame(item as AnyNode),
          )
        : typeof value === "object" &&
          value !== null &&
          "type" in value &&
          callsFrame(value as AnyNode)),
  );
}

function calledName(node: CallNode): string | undefined {
  const { callee } = node;
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression") return staticName(callee);
  return undefined;
}

function returnsLiteral(node: AnyNode | undefined, value: boolean): boolean {
  return (
    node?.type === "ArrowFunctionExpression" &&
    node.params.length === 0 &&
    node.body.type === "Literal" &&
    node.body.value === value
  );
}

export const noTypedArgName: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Name page callback args after their role.",
    },
    schema: [],
    messages: {
      placeholder:
        "Name '{{name}}' after its role, such as 'attachmentPath', 'itemKey' or 'expectedCount', in both the callback and its args.",
    },
  },
  create(context) {
    return {
      Identifier(node) {
        if (/^__typedArg\d+$/.test(node.name))
          context.report({
            node,
            messageId: "placeholder",
            data: { name: node.name },
          });
      },
    };
  },
};

export const noPollAdapter: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Await a poll directly instead of adapting it to a boolean.",
    },
    schema: [],
    messages: {
      adapter:
        "Write 'await obRunUntil(…)': a timeout rejects with 'what' and the last value. Keep '.then(() => true, () => false)' only where the caller acts on a timeout.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type === "MemberExpression" &&
          staticName(callee) === "then" &&
          node.arguments.length === 2 &&
          returnsLiteral(node.arguments[0], true) &&
          returnsLiteral(node.arguments[1], false)
        )
          context.report({ node, messageId: "adapter" });
      },
    };
  },
};

export const noPollWrapper: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Call a poll directly instead of through an inline wrapper.",
    },
    schema: [],
    messages: {
      wrapper:
        "Call '{{name}}' directly with its 'ready' and 'tries' options; an inline wrapper hides the poll.",
    },
  },
  create(context) {
    function polled(node: AnyNode | undefined): CallNode | undefined {
      let at = node;
      while (at) {
        if (at.type === "AwaitExpression") at = at.argument as AnyNode;
        else if (at.type === "CallExpression") {
          if (pollCalls.has(calledName(at) ?? "")) return at;
          if (at.callee.type !== "MemberExpression") return undefined;
          at = at.callee.object as AnyNode;
        } else return undefined;
      }
      return undefined;
    }
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== "ArrowFunctionExpression" &&
          callee.type !== "FunctionExpression"
        )
          return;
        const { body } = callee;
        const poll = polled(
          body && body.type !== "BlockStatement" ? body : undefined,
        );
        if (poll)
          context.report({
            node,
            messageId: "wrapper",
            data: { name: calledName(poll) },
          });
      },
    };
  },
};

export const noGeneratedPollLabel: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Describe the awaited condition in a poll's 'what'.",
    },
    schema: [],
    messages: {
      label:
        "Describe the awaited condition, such as 'the Annotation View to list the pinned item', instead of a source location.",
    },
  },
  create(context) {
    return {
      Property(node) {
        const { key, value } = node;
        if (
          node.computed ||
          key.type !== "Identifier" ||
          key.name !== "what" ||
          value.type !== "Literal" ||
          typeof value.value !== "string" ||
          !/\.[cm]?[jt]sx?:\d+$/.test(value.value)
        )
          return;
        context.report({ node: value, messageId: "label" });
      },
    };
  },
};

function stringifies(node: AnyNode | undefined): boolean {
  if (!node || typeof node !== "object") return false;
  if (
    node.type === "Literal" &&
    (node.value === "true" || node.value === "false") &&
    (node.parent?.type === "ReturnStatement" ||
      node.parent?.type === "ArrowFunctionExpression" ||
      node.parent?.type === "ConditionalExpression")
  )
    return true;
  if (
    node.type === "Identifier" &&
    node.name === "String" &&
    node.parent?.type === "CallExpression"
  )
    return true;
  for (const key of Object.keys(node)) {
    if (key === "parent") continue;
    const child: unknown = Reflect.get(node, key);
    for (const part of Array.isArray(child) ? child : [child])
      if (part && typeof part === "object" && "type" in part)
        if (stringifies(part as AnyNode)) return true;
  }
  return false;
}

export const noStringTransport: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep poll values typed instead of converting them to strings.",
    },
    schema: [],
    messages: {
      nested:
        "Drop the outer 'String(…)': converting a value that is already a string changes nothing.",
      boolean:
        "Return the boolean and compare with '=== true' (the default 'ready'), not the string \"{{text}}\".",
    },
  },
  create(context) {
    const isString = (node: AnyNode | undefined): node is CallNode =>
      node?.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === "String" &&
      node.arguments.length === 1;
    return {
      CallExpression(node) {
        if (isString(node) && isString(node.arguments[0]))
          context.report({ node, messageId: "nested" });
        if (!pollCalls.has(calledName(node) ?? "")) return;
        const options = node.arguments[3];
        if (options?.type !== "ObjectExpression") return;
        if (!stringifies(node.arguments[1])) return;
        for (const option of options.properties) {
          if (
            option.type !== "Property" ||
            option.key.type !== "Identifier" ||
            option.key.name !== "ready"
          )
            continue;
          const seek = (at: AnyNode): void => {
            if (
              at.type === "Literal" &&
              (at.value === "true" || at.value === "false") &&
              at.parent?.type === "BinaryExpression"
            )
              context.report({
                node: at,
                messageId: "boolean",
                data: { text: at.value },
              });
            for (const key of Object.keys(at)) {
              if (key === "parent") continue;
              const child: unknown = Reflect.get(at, key);
              for (const part of Array.isArray(child) ? child : [child])
                if (part && typeof part === "object" && "type" in part)
                  seek(part as AnyNode);
            }
          };
          seek(option.value);
        }
      },
    };
  },
};

const MENU_ITEM_CLASS = /(?<![\w-])menu-item(?![a-z\d])/;
/** page.menu finds the items, and the locator of a walk lists them among the controls that a step can name. */
const menuItemOwner =
  /(?:^|[\\/])packages[\\/]e2e[\\/]src[\\/](?:page-helpers|mobile[\\/]android|walk[\\/]locator)\.ts$/;

export const noRawMenuItem: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects the class of Obsidian's menu items, menu-item, in a string of the End-to-end Run. page.menu of page-helpers.ts owns it.",
    },
    schema: [],
    messages: {
      menuItem:
        "Open the menu with 'const menu = await page.menu(what, () => press(button, what))', then use 'menu.press(label)', 'menu.rows', 'menu.submenu(label)' or 'menu.close()'. An item found by its class can be pressed before Obsidian binds the menu's keys, and the keys then stay bound with no menu.",
    },
  },
  create(context) {
    if (menuItemOwner.test(context.filename)) return {};
    const check = (node: Node, text: string) => {
      if (MENU_ITEM_CLASS.test(text))
        context.report({ node, messageId: "menuItem" });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};

const WINDOW_NAME = /^(?:win|window|popout|\w+(?:Win|Window|Popout))$/;
const windowProperties = new Set([
  "win",
  "window",
  "activeWindow",
  "defaultView",
  "rootSplit",
  "electronWindow",
  "webContents",
]);
const windowGetters = new Set([
  "getContainer",
  "getPopoutWindow",
  "getCurrentWindow",
  "getCurrentWebContents",
]);

function isWindow(
  context: Context,
  node: AnyNode,
  seen = new Set<AnyNode>(),
): boolean {
  if (seen.has(node)) return false;
  seen.add(node);
  switch (node.type) {
    case "TSNonNullExpression":
    case "TSAsExpression":
    case "ChainExpression":
    case "ParenthesizedExpression":
      return isWindow(context, node.expression, seen);
    case "MemberExpression":
      return windowProperties.has(staticName(node) ?? "");
    case "CallExpression":
      return windowGetters.has(calledName(node) ?? "");
    case "Identifier": {
      if (WINDOW_NAME.test(node.name)) return true;
      const alias = constOf(definitionOf(context, node));
      return (
        alias?.id.type === "Identifier" &&
        isWindow(context, alias.init as AnyNode, seen)
      );
    }
    default:
      return false;
  }
}

export const noRawWindowFocus: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects focus() on a window or a window container in the End-to-end Run.",
    },
    schema: [],
    messages: {
      windowFocus:
        "Switch windows with 'await page.activateLeafWindow(leaf)' or 'await page.activateMainWindow()'. focus() returns before the window has the focus, and Obsidian opens a modal in the window that is active at that moment.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type === "MemberExpression" &&
          staticName(callee) === "focus" &&
          isWindow(context, callee.object)
        )
          context.report({ node, messageId: "windowFocus" });
      },
    };
  },
};

const CONSOLE_OUTPUT = new Set([
  "log",
  "info",
  "debug",
  "warn",
  "error",
  "table",
  "dir",
  "trace",
]);

function isStdWrite(callee: CallNode["callee"]): boolean {
  return (
    callee.type === "MemberExpression" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "write" &&
    callee.object.type === "MemberExpression" &&
    callee.object.object.type === "Identifier" &&
    callee.object.object.name === "process" &&
    callee.object.property.type === "Identifier" &&
    (callee.object.property.name === "stdout" ||
      callee.object.property.name === "stderr")
  );
}

function isConsoleOutput(callee: CallNode["callee"]): boolean {
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "console" &&
    callee.property.type === "Identifier" &&
    CONSOLE_OUTPUT.has(callee.property.name)
  );
}

function inFailureHook(context: Context, node: CallNode): boolean {
  for (let at: CallNode["parent"] | null = node.parent; at; at = at.parent)
    if (
      at.type === "CallExpression" &&
      at.callee.type === "Identifier" &&
      isNamed(context, at.callee, "onTestFailed")
    )
      return true;
  return false;
}

export const noTestOutput: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Rejects a process.stdout or process.stderr write and a console call in a test file outside onTestFailed.",
    },
    messages: {
      testOutput:
        "Print diagnostic output inside onTestFailed(() => ...), so a passing test prints nothing and the test log stays short.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          (isStdWrite(node.callee) || isConsoleOutput(node.callee)) &&
          !inFailureHook(context, node)
        )
          context.report({ node, messageId: "testOutput" });
      },
    };
  },
};

export const noMutationObserver: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects constructing MutationObserver in test files and test fixtures.",
    },
    messages: {
      mutationObserver:
        "Await the completion signal of the code under test ({{completionSignal}}) instead of a DOM change: a test that watches the DOM structure tests the markup of the view, not our behavior (policies/ui-testing.md, policies/test-timing.md). Only DOM that third-party code changes (Obsidian, CodeMirror, PDF.js) may be watched: give the file its number of observers in HELD_REPORTS of packages/config/oxlint-test-rules.ts, where the number of this rule may go up.",
    },
    schema: [],
  },
  create(context) {
    const { completionSignal } = writingOf(context);
    return {
      NewExpression(node) {
        const { callee } = node;
        const isObserver =
          (callee.type === "Identifier" &&
            callee.name === "MutationObserver") ||
          (callee.type === "MemberExpression" &&
            staticName(callee) === "MutationObserver");
        if (isObserver)
          context.report({
            node,
            messageId: "mutationObserver",
            data: { completionSignal },
          });
      },
    };
  },
};

const mountedUiPackage =
  /^(?:react-dom(?:\/.*)?|preact(?:\/.*)?|preact-render-to-string(?:\/.*)?|react-test-renderer(?:\/.*)?|@testing-library\/.+)$/;
const primitiveWorkspace = /(?:^|[\\/])packages[\\/](?:ui|obsidian-kit)[\\/]/;

function importsMountingApi(source: string): boolean {
  return mountedUiPackage.test(source);
}

export const noMountedViewTest: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects mounting or rendering React or Preact components in test files and test fixtures outside packages/ui and packages/obsidian-kit, also to an HTML string with react-dom/server or preact-render-to-string. Rejects super.onOpen() too: onOpen of an Obsidian view is protected, so a test that opens a view does it through a subclass.",
    },
    messages: {
      mountedView:
        "A unit test does not render a view: what a view shows is in its declaration. Test the choice that the view shows through the typed value of the function or store below it, prove a user task in a journey, or delete the test. Rendered component tests belong only in packages/ui and packages/obsidian-kit.",
      openedView:
        "A unit test does not open a view: onOpen renders it. Test the store or the function below the view in Node, and prove what the open view does in a journey (policies/ui-testing.md).",
    },
    schema: [],
  },
  create(context) {
    if (primitiveWorkspace.test(context.filename)) return {};
    const found: { node: AnyNode }[] = [];
    return {
      ImportDeclaration(node) {
        if (
          typeof node.source.value === "string" &&
          importsMountingApi(node.source.value)
        )
          found.push({ node });
      },
      ImportExpression(node) {
        if (
          node.source.type === "Literal" &&
          typeof node.source.value === "string" &&
          importsMountingApi(node.source.value)
        )
          found.push({ node });
      },
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type === "MemberExpression" &&
          callee.object.type === "Super" &&
          staticName(callee) === "onOpen"
        )
          context.report({ node, messageId: "openedView" });
      },
      "Program:exit"() {
        for (const { node } of found)
          context.report({ node, messageId: "mountedView" });
      },
    };
  },
};

const CLOCK_OBJECTS = new Set(["Date", "performance", "process", "Temporal"]);
const PROCESS_CLOCKS = new Set([
  "hrtime",
  "cpuUsage",
  "threadCpuUsage",
  "resourceUsage",
]);
/** Each one calls Date.now, so it ignores TestClock and follows fake timers. */
const DATE_TIME_CLOCKS = new Set([
  "nowUnsafe",
  "isFutureUnsafe",
  "isPastUnsafe",
]);
/** Each one calls new Date() when it gets no now. */
const CRON_CLOCKS = new Set(["next", "prev", "sequence"]);
const FAKE_TIMER_CLOCKS = new Set([
  "Date.now",
  "new Date()",
  "performance.now",
  "process.hrtime",
]);
const EXCEPTION = /^\s*real-clock:/u;
const EXCEPTION_FORM = regex(
  "^\\s*real-clock:\\s*\\S.*?,\\s*until (?<until>\\d{4}-\\d{2}-\\d{2}),\\s*approved by Aiden\\s*$",
  "u",
);
function isItemQuery(source: string, importer: string): boolean {
  return (
    source === "@zotlit/item-query" ||
    source.startsWith("@zotlit/item-query/") ||
    resolveSource(source, importer).includes("/item-query/src/")
  );
}

export const noRealClock: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects, in a test file or a test fixture, a read of a real clock: Date.now, new Date() with no argument, performance.now, process.hrtime, process.cpuUsage, process.threadCpuUsage, process.resourceUsage and Temporal.Now (except timeZoneId), as a global, a member of globalThis, window or self, or an import of node:perf_hooks or node:process, nowUnsafe, isFutureUnsafe and isPastUnsafe of the DateTime module of Effect, a call of next, prev or sequence of the Cron module of Effect with no now argument or with undefined, and a call of deadlineStop of @zotlit/item-query with no clock argument. A local object of the same name is a fake and passes, as do a clock that the file replaces with vi.spyOn and, in a file that calls vi.useFakeTimers, Date, performance.now and process.hrtime. The three DateTime functions call Date.now, so they pass where Date.now passes. The three Cron functions call new Date(), so they pass where new Date() passes: under vi.useFakeTimers, not under a spy on Date.now. A read with the comment `real-clock: <reason>, until YYYY-MM-DD, approved by Aiden` on its line or the line above passes until that date.",
    },
    messages: {
      read: "{{what}} reads the real clock, so the test passes or fails by the load of the machine. Inject a clock, read DateTime.now, DateTime.isFuture or DateTime.isPast under it.effect with TestClock, pass the time of DateTime.now to Cron.next, Cron.prev or Cron.sequence as now, count steps (the work units that @zotlit/item-query charges to its QueryStop), wait on a completion signal, or move CPU timing to a *.bench.ts, which CI does not run. Only a read that Aiden approved stays, with the comment `// real-clock: <reason>, until YYYY-MM-DD, approved by Aiden` on its line or the line above.",
      exception:
        "Write a real-clock exception as `// real-clock: <reason>, until YYYY-MM-DD, approved by Aiden`, on the line of the read or the line above it.",
      expired:
        "This real-clock exception ended on {{until}}. Remove the clock read, or get a new date approved by Aiden.",
    },
    schema: [],
  },
  create(context) {
    let fakeTimers = false;
    const spied = new Set<string>();
    const reads: { node: AnyNode; what: string; clock?: string }[] = [];
    function clockObject(node: AnyNode): string | undefined {
      if (node.type === "MemberExpression")
        return [...CLOCK_OBJECTS].find(
          (name) =>
            isWindowMember(node, name) &&
            node.object.type === "Identifier" &&
            definitionOf(context, node.object) === undefined,
        );
      if (node.type !== "Identifier" || !CLOCK_OBJECTS.has(node.name))
        return undefined;
      const definition = definitionOf(context, node);
      if (definition === undefined) return node.name;
      const imported = importOf(definition);
      const module = imported?.source.replace(/^node:/u, "");
      return (node.name === "performance" &&
        module === "perf_hooks" &&
        imported?.name === "performance") ||
        (node.name === "process" &&
          module === "process" &&
          (imported?.name === "default" || imported?.name === "*"))
        ? node.name
        : undefined;
    }
    function isEffectModule(node: AnyNode, module: string): boolean {
      if (node.type !== "Identifier") return false;
      const imported = importOf(definitionOf(context, node));
      return (
        imported !== undefined &&
        (imported.name === "*"
          ? imported.source === `effect/${module}`
          : imported.name === module &&
            isEffectEntry(imported.source, context.filename))
      );
    }
    function effectFunction(
      callee: AnyNode,
      module: string,
    ): string | undefined {
      if (callee.type === "MemberExpression")
        return isEffectModule(callee.object, module)
          ? staticName(callee)
          : undefined;
      if (callee.type !== "Identifier") return undefined;
      const imported = importOf(definitionOf(context, callee));
      return imported?.source === `effect/${module}`
        ? imported.name
        : undefined;
    }
    function readDateTime(node: AnyNode, reference: AnyNode): void {
      const name = effectFunction(reference, "DateTime");
      if (name !== undefined && DATE_TIME_CLOCKS.has(name))
        reads.push({ node, what: `DateTime.${name}`, clock: "Date.now" });
    }
    function clockOf(node: AnyNode): string | undefined {
      if (node.type !== "MemberExpression") return undefined;
      const name = staticName(node);
      if (name === undefined) return undefined;
      const owner = node.object;
      if (name === "now") {
        const clock = clockObject(owner);
        if (clock === "Date" || clock === "performance") return `${clock}.now`;
      }
      if (PROCESS_CLOCKS.has(name) && clockObject(owner) === "process")
        return `process.${name}`;
      return name !== "timeZoneId" &&
        owner.type === "MemberExpression" &&
        staticName(owner) === "Now" &&
        clockObject(owner.object) === "Temporal"
        ? `Temporal.Now.${name}`
        : undefined;
    }
    return {
      MemberExpression(node) {
        const { parent } = node;
        if (parent.type === "AssignmentExpression" && parent.left === node)
          return;
        const what = clockOf(node);
        if (what !== undefined) reads.push({ node, what });
        readDateTime(node, node);
      },
      NewExpression(node) {
        if (node.arguments.length === 0 && clockObject(node.callee) === "Date")
          reads.push({ node, what: "new Date()" });
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === "MemberExpression" && rootName(callee) === "vi") {
          const method = staticName(callee);
          if (method === "useFakeTimers") fakeTimers = true;
          const [target, member] = node.arguments;
          if (
            method === "spyOn" &&
            target &&
            member?.type === "Literal" &&
            typeof member.value === "string"
          ) {
            const owner =
              target.type === "MemberExpression" &&
              staticName(target) === "Now" &&
              clockObject(target.object) === "Temporal"
                ? "Temporal.Now"
                : clockObject(target);
            if (owner !== undefined) spied.add(`${owner}.${member.value}`);
          }
        }
        const cron = effectFunction(callee, "Cron");
        const now = node.arguments[1];
        if (
          cron !== undefined &&
          CRON_CLOCKS.has(cron) &&
          (now === undefined ||
            (now.type === "Identifier" && now.name === "undefined"))
        )
          reads.push({
            node,
            what: `Cron.${cron} with no now argument`,
            clock: "new Date()",
          });
        if (callee.type !== "Identifier" || node.arguments.length >= 2) return;
        const imported = importOf(definitionOf(context, callee));
        if (
          imported?.name === "deadlineStop" &&
          isItemQuery(imported.source, context.filename)
        )
          reads.push({
            node,
            what: "deadlineStop with no clock argument",
          });
        readDateTime(node, callee);
      },
      "Program:exit"() {
        const exceptions = context.sourceCode
          .getAllComments()
          .filter((comment) => EXCEPTION.test(comment.value));
        const reported = new Set<unknown>();
        const today = Temporal.Now.plainDateISO();
        const counted = reads.filter(({ node, what, clock = what }) => {
          if (spied.has(clock) || (fakeTimers && FAKE_TIMER_CLOCKS.has(clock)))
            return false;
          const { line } = node.loc.start;
          const comment = exceptions.find(
            ({ loc }) => loc.end.line === line - 1 || loc.start.line === line,
          );
          if (comment === undefined) return true;
          if (reported.has(comment)) return false;
          reported.add(comment);
          const until = EXCEPTION_FORM.exec(comment.value)?.groups.until;
          let end: Temporal.PlainDate | undefined;
          try {
            end =
              until === undefined
                ? undefined
                : Temporal.PlainDate.from(until, { overflow: "reject" });
          } catch {
            end = undefined;
          }
          if (end === undefined)
            context.report({ loc: comment.loc, messageId: "exception" });
          else if (Temporal.PlainDate.compare(end, today) < 0)
            context.report({
              loc: comment.loc,
              messageId: "expired",
              data: { until: end.toString() },
            });
          return false;
        });
        for (const { node, what } of counted)
          context.report({ node, messageId: "read", data: { what } });
      },
    };
  },
};

type Surface = "text" | "style" | "layout";

const MESSAGES_MODULE =
  /(?:^|[/#])(?:paraglide\/messages\.js|messages\.ts|m\.ts|m)$/u;
const RENDER_MODULES = new Set([
  "react-dom/server",
  "react-dom/server.browser",
  "react-dom/server.node",
  "react-dom/server.edge",
  "preact-render-to-string",
]);
const SURFACE_MEMBERS = new Map<string, Surface>([
  ["textContent", "text"],
  ["innerText", "text"],
  ["innerHTML", "text"],
  ["outerHTML", "text"],
  ["className", "style"],
  ["classList", "style"],
  ["style", "style"],
  ["offsetWidth", "layout"],
  ["offsetHeight", "layout"],
  ["offsetTop", "layout"],
  ["offsetLeft", "layout"],
  ["clientWidth", "layout"],
  ["clientHeight", "layout"],
]);
const SURFACE_CALLS = new Map<string, Surface>([
  ["textContent", "text"],
  ["innerText", "text"],
  ["innerHTML", "text"],
  ["allTextContents", "text"],
  ["allInnerTexts", "text"],
  ["getByText", "text"],
  ["getComputedStyle", "style"],
  ["getBoundingClientRect", "layout"],
  ["getClientRects", "layout"],
  ["boundingBox", "layout"],
]);
const SURFACE_MATCHERS = new Map<string, Surface>([
  ["toHaveText", "text"],
  ["toContainText", "text"],
  ["toHaveTextContent", "text"],
  ["toHaveClass", "style"],
  ["toHaveCSS", "style"],
  ["toHaveStyle", "style"],
  ["toHaveScreenshot", "layout"],
  ["toMatchAriaSnapshot", "layout"],
]);
const SURFACE_ATTRIBUTES = new Map<string, Surface>([
  ["class", "style"],
  ["style", "style"],
]);
const ELEMENT_LOCATORS = new Set([
  "getByRole",
  "getByLabel",
  "getByPlaceholder",
  "getByAltText",
  "getByTitle",
  "getByTestId",
  "locator",
  "querySelector",
  "querySelectorAll",
  "closest",
]);

export const noUiSurfaceAssertion: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects, in a test file, a test fixture or a journey, an assertion on what the declarative UI already states: its text (a call of m from a message module, textContent, innerText, innerHTML, outerHTML, the Playwright text reads, getByText, an HTML string of react-dom/server or preact-render-to-string, and the matchers toHaveText, toContainText and toHaveTextContent), its style (className, classList, a CSS property or getPropertyValue of style, getComputedStyle, the class or style attribute, and the matchers toHaveClass, toHaveCSS and toHaveStyle) and its layout (getBoundingClientRect, getClientRects, boundingBox, the offset and client sizes, and the matchers toHaveScreenshot and toMatchAriaSnapshot). A value reaches an assertion when it is inside an expect call or in the initializer of a const that an assertion reads. A value in the arguments of a call that finds an element (getByRole, getByLabel, getByPlaceholder, getByAltText, getByTitle, getByTestId, locator, querySelector, querySelectorAll or closest) locates and passes.",
    },
    messages: {
      surface:
        "This assertion checks the {{surface}} of the UI, which the view already declares, so the test only repeats the view and must change with each edit of it. Assert the outcome of the task: the data that it writes, the state that it reaches, the navigation, the action that it sends or the error that it reports. Test a choice of the view (which message, which control) through the typed value of the function or store below the view. If the test checks nothing else, delete it.",
    },
    schema: [],
  },
  create(context) {
    const found = new Map<AnyNode, Surface>();
    const reaches = new Map<AnyNode, boolean>();

    function isMessages(node: AnyNode): boolean {
      if (node.type !== "Identifier") return false;
      const imported = importOf(definitionOf(context, node));
      return imported !== undefined && MESSAGES_MODULE.test(imported.source);
    }
    function isRender(node: AnyNode): boolean {
      if (node.type !== "Identifier") return false;
      const imported = importOf(definitionOf(context, node));
      return imported !== undefined && RENDER_MODULES.has(imported.source);
    }
    function locatesElement(call: AnyNode, argument: AnyNode): boolean {
      if (call.type !== "CallExpression" || call.callee === argument)
        return false;
      const { callee } = call;
      const name =
        callee.type === "MemberExpression"
          ? staticName(callee)
          : callee.type === "Identifier"
            ? callee.name
            : undefined;
      return name !== undefined && ELEMENT_LOCATORS.has(name);
    }
    function isFunction(node: AnyNode): boolean {
      return (
        node.type === "ArrowFunctionExpression" ||
        node.type === "FunctionExpression" ||
        node.type === "FunctionDeclaration"
      );
    }
    function flowsIntoExpect(node: AnyNode, seen: Set<AnyNode>): boolean {
      for (
        let from: AnyNode = node, at = node.parent;
        at;
        from = at, at = at.parent
      ) {
        if (at.type === "CallExpression") {
          if (isExpectChain(context, at.callee)) return true;
          if (locatesElement(at, from)) return false;
        } else if (at.type === "VariableDeclarator" && at.init === from) {
          if (seen.has(at)) return false;
          seen.add(at);
          return context.sourceCode
            .getDeclaredVariables(at)
            .some((variable) =>
              variable.references.some(
                (reference) =>
                  !reference.init &&
                  flowsIntoExpect(reference.identifier, seen),
              ),
            );
        } else if (at.type === "ReturnStatement") {
          let fn = at.parent as AnyNode | null;
          while (fn && !isFunction(fn)) fn = fn.parent;
          if (!fn) return false;
          at = fn;
        } else if (isFunction(at)) {
          if (
            at.type !== "ArrowFunctionExpression" ||
            at.body !== from ||
            from.type === "BlockStatement"
          )
            return false;
        } else if (at.type === "Program") return false;
      }
      return false;
    }
    function readsDeclaredStyle(node: AnyNode): boolean {
      const outer = node.parent;
      if (outer?.type !== "MemberExpression" || outer.object !== node)
        return false;
      const property = staticName(outer);
      const call = outer.parent;
      return call?.type === "CallExpression" && call.callee === outer
        ? property === "getPropertyValue"
        : property !== undefined;
    }
    function check(node: AnyNode, surface: Surface): void {
      if (found.has(node)) return;
      let result = reaches.get(node);
      if (result === undefined) {
        result = flowsIntoExpect(node, new Set());
        reaches.set(node, result);
      }
      if (result) found.set(node, surface);
    }

    return {
      MemberExpression(node) {
        const name = staticName(node);
        const surface =
          name === undefined ? undefined : SURFACE_MEMBERS.get(name);
        const { parent } = node;
        if (
          surface === undefined ||
          (parent.type === "CallExpression" && parent.callee === node) ||
          (parent.type === "AssignmentExpression" && parent.left === node) ||
          (name === "style" && !readsDeclaredStyle(node))
        )
          return;
        check(node, surface);
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === "MemberExpression") {
          const name = staticName(callee);
          if (name === undefined) return;
          if (isExpectChain(context, callee)) {
            const matcher = SURFACE_MATCHERS.get(name);
            const [first] = node.arguments;
            const attribute =
              name === "toHaveAttribute" &&
              first?.type === "Literal" &&
              typeof first.value === "string"
                ? SURFACE_ATTRIBUTES.get(first.value)
                : undefined;
            const surface = matcher ?? attribute;
            if (surface !== undefined) found.set(node, surface);
            return;
          }
          if (isMessages(callee.object)) {
            check(node, "text");
            return;
          }
          const [first] = node.arguments;
          if (
            name === "getAttribute" &&
            first?.type === "Literal" &&
            typeof first.value === "string" &&
            SURFACE_ATTRIBUTES.has(first.value)
          ) {
            check(node, "style");
            return;
          }
          const surface = SURFACE_CALLS.get(name);
          if (surface !== undefined) check(node, surface);
          return;
        }
        if (callee.type !== "Identifier") return;
        if (isRender(callee)) check(node, "text");
        else if (
          callee.name === "getComputedStyle" &&
          definitionOf(context, callee) === undefined
        )
          check(node, "style");
      },
      "Program:exit"() {
        for (const [node, surface] of found)
          context.report({ node, messageId: "surface", data: { surface } });
      },
    };
  },
};

export function withHeldReports(rule: Rule): Rule {
  return {
    ...rule,
    meta: {
      ...rule.meta,
      messages: {
        ...rule.meta?.messages,
        raised:
          "This file has {{now}} reports of this rule and may keep {{held}}. Fix the ones that your change adds; a number in HELD_REPORTS of packages/config/oxlint-test-rules.ts only goes down, unless the message of the rule says that it may go up.",
        lowered:
          "This file has {{now}} reports of this rule. Lower its number, {{held}}, in HELD_REPORTS of packages/config/oxlint-test-rules.ts, or take the file out at 0.",
      },
      schema: [
        {
          type: "object",
          properties: {
            held: { type: "object", additionalProperties: { type: "integer" } },
          },
          additionalProperties: false,
        },
      ],
    },
    create(context) {
      const { held: files = {} } = (context.options[0] ?? {}) as {
        held?: Record<string, number>;
      };
      const held = Object.entries(files).find(([file]) =>
        matchesWorkspaceGlob(context.filename, [file]),
      )?.[1];
      if (held === undefined) return rule.create!(context);
      const reports: Parameters<Context["report"]>[0][] = [];
      const visitor = rule.create!(
        new Proxy({} as Context, {
          get: (_, key) =>
            key === "report"
              ? (report: (typeof reports)[number]) => void reports.push(report)
              : (Reflect.get(context, key) as unknown),
        }),
      );
      return {
        ...visitor,
        "Program:exit"(node) {
          visitor["Program:exit"]?.(node);
          const now = reports.length;
          if (now === held) return;
          const data = { now, held };
          if (now < held) context.report({ node, messageId: "lowered", data });
          else {
            context.report({ node, messageId: "raised", data });
            for (const report of reports) context.report(report);
          }
        },
      };
    },
  };
}

export default {
  meta: { name: "zotlit-tests" },
  rules: {
    "no-eval-capture": noEvalCapture,
    "no-fixed-wait": withHeldReports(noFixedWait),
    "no-press-before-stands": noPressBeforeStands,
    "no-class-assertion": noClassAssertion,
    "no-markup-assertion": noMarkupAssertion,
    "no-mounted-view-test": withHeldReports(noMountedViewTest),
    "no-ui-surface-assertion": withHeldReports(noUiSurfaceAssertion),
    "no-mutation-observer": withHeldReports(noMutationObserver),
    "no-source-text": noSourceText,
    "no-internal-mock": noInternalMock,
    "no-typed-arg-name": noTypedArgName,
    "no-poll-adapter": noPollAdapter,
    "no-poll-wrapper": noPollWrapper,
    "no-generated-poll-label": noGeneratedPollLabel,
    "no-string-transport": noStringTransport,
    "no-raw-menu-item": noRawMenuItem,
    "no-raw-window-focus": noRawWindowFocus,
    "no-test-output": noTestOutput,
    "no-real-clock": withHeldReports(noRealClock),
  },
};
