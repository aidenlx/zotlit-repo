import { isBuiltin } from "node:module";

import type { AstNode, Context, Rule } from "./oxlint-ast.ts";
import {
  constOf,
  definitionOf,
  effectMemberOf,
  effectModule,
  importOf,
  matchesWorkspaceGlob,
  zoneOfFile,
} from "./oxlint-ast.ts";
import { writingOf } from "./oxlint-package-writing.ts";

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

export type PlainDate = `${number}-${number}-${number}`;

interface Held {
  readonly file: string;
  readonly why: string;
  readonly until?: PlainDate;
}

type AppKind = "isDesktopApp" | "isMobileApp" | "isDesktop";
type LayoutKind =
  | "isMobile"
  | "isPhone"
  | "isTablet"
  | "isIosApp"
  | "isAndroidApp";
type Reads<Name extends string> = Readonly<Partial<Record<Name, number>>>;

export type HostRead =
  | (Held & { readonly reads: Reads<LayoutKind> })
  | (Held & {
      readonly reads: Reads<AppKind | LayoutKind>;
      readonly until: PlainDate;
    });

export interface InertService extends Held {
  readonly service: string;
  readonly members: number;
  readonly until: PlainDate;
}

interface Site {
  readonly node: AstNode;
  readonly data: Readonly<Record<string, string>>;
}

const heldMessages = {
  lowered:
    "packages/config/host-reads.ts allows {{allowed}} of {{subject}} in this file, and the file has {{found}}. Lower the number, and delete it at 0.",
  expired:
    "The entry of {{subject}} in packages/config/host-reads.ts ended on {{until}}: {{why}}. Do that, or get a new date from the maintainer.",
};

const heldOption = (name: string) => [
  {
    type: "object" as const,
    properties: {
      [name]: { type: "array" as const, items: { type: "object" as const } },
    },
    additionalProperties: false,
  },
];

function reportBeyondHeld(
  context: Context,
  program: AstNode,
  {
    messageId,
    found,
    held,
  }: {
    readonly messageId: string;
    readonly found: ReadonlyMap<string, readonly Site[]>;
    readonly held: ReadonlyMap<string, Held & { readonly count: number }>;
  },
): void {
  for (const name of new Set([...held.keys(), ...found.keys()])) {
    const subject = `\`${name}\``;
    const sites = found.get(name) ?? [];
    const { count: allowed = 0, until, why } = held.get(name) ?? {};
    if (
      until !== undefined &&
      Temporal.PlainDate.compare(until, Temporal.Now.plainDateISO()) < 0
    )
      context.report({
        node: program as never,
        messageId: "expired",
        data: { subject, until, why },
      });
    if (sites.length < allowed)
      context.report({
        node: program as never,
        messageId: "lowered",
        data: { subject, allowed, found: sites.length },
      });
    if (sites.length > allowed)
      for (const { node, data } of sites)
        context.report({
          node: node as never,
          messageId,
          data: { ...data, allowed },
        });
  }
}

const VARIES_ON_MOBILE: ReadonlySet<string> = new Set([
  "isPhone",
  "isTablet",
  "isIosApp",
  "isAndroidApp",
]);
const HOST_KINDS: ReadonlySet<string> = new Set([
  "isDesktopApp",
  "isMobileApp",
  "isDesktop",
  "isMobile",
  ...VARIES_ON_MOBILE,
]);

function propertyName(
  key: AstNode | undefined,
  computed: boolean | undefined,
): string | undefined {
  const name =
    key?.type === "Literal"
      ? key.value
      : key?.type === "Identifier" && !computed
        ? key.name
        : undefined;
  return typeof name === "string" ? name : undefined;
}

export const noAppKindBranch: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a read of the kind of the host (`isDesktopApp`, `isMobile`, `isPhone` and the like) on any object, beyond the reads that host-reads.ts allows a shared file. In a file that one host loads, report each such read that is constant there.",
    },
    messages: {
      appKind:
        "`{{name}}` chooses by the host. If the hosts can do different things, make it a Context.Service in the `requires` of the feature, with a Layer in `src/desktop/` and one in `src/mobile/`; copy packages/host-files. If only the layout differs, {{insteadOfLayoutRead}}. A layout read that needs none of these raises the number of this file in packages/config/host-reads.ts, now {{allowed}}, with a reason and the lead's countersign.",
      constant:
        "`{{name}}` is constant in the {{zone}} zone. Delete the check.",
      ...heldMessages,
    },
    schema: heldOption("reads"),
  },
  create(context) {
    const zone = zoneOfFile(context.filename);
    const { insteadOfLayoutRead } = writingOf(context);
    const { reads: list = [] } = (context.options[0] ?? {}) as {
      reads?: readonly HostRead[];
    };
    const found = new Map<string, Site[]>();
    const read = (node: AstNode, name: string | undefined) => {
      if (name === undefined || !HOST_KINDS.has(name)) return;
      if (zone !== "desktop" && zone !== "mobile")
        found.set(name, [
          ...(found.get(name) ?? []),
          { node, data: { name, insteadOfLayoutRead } },
        ]);
      else if (zone === "desktop" || !VARIES_ON_MOBILE.has(name))
        context.report({
          node: node as never,
          messageId: "constant",
          data: { name, zone },
        });
    };
    return {
      MemberExpression(node) {
        read(node, propertyName(node.property, node.computed));
      },
      ObjectPattern(node) {
        for (const property of node.properties)
          if (property.type === "Property")
            read(property, propertyName(property.key, property.computed));
      },
      "Program:exit"(program) {
        const held = new Map(
          list
            .filter(({ file }) =>
              matchesWorkspaceGlob(context.filename, [file]),
            )
            .flatMap(({ reads, ...entry }) =>
              Object.entries(reads).map(
                ([name, count]) => [name, { ...entry, count }] as const,
              ),
            ),
        );
        reportBeyondHeld(context, program, {
          messageId: "appKind",
          found,
          held,
        });
      },
    };
  },
};

interface FunctionNode extends AstNode {
  readonly body: AstNode & { readonly body?: readonly AstNode[] };
}

interface ParentNode extends AstNode {
  readonly expression?: AstNode;
  readonly argument?: AstNode | null;
  readonly elements?: readonly (AstNode | null)[];
  readonly properties?: readonly AstNode[];
}

const isFunction = (node: AstNode | undefined): node is FunctionNode =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression";

const CONSTANT_EFFECTS: ReadonlySet<string> = new Set([
  "void",
  "undefined",
  "never",
  "empty",
]);
const EFFECTS_OF_THEIR_ARGUMENTS: ReadonlySet<string> = new Set([
  "succeed",
  "sync",
  "make",
  "concat",
]);
const EFFECT_FAILURES: ReadonlySet<string> = new Set(["fail", "die"]);
const COLLECTIONS: ReadonlySet<string> = new Set(["Map", "Set"]);
const EFFECT_FUNCTIONS: ReadonlySet<string> = new Set(["fn", "fnUntraced"]);

function constantTest(context: Context): (node?: AstNode | null) => boolean {
  const reading = new Set<AstNode>();
  const calledWithConstants = new Set<AstNode>();
  const every = (nodes: readonly (AstNode | null | undefined)[] = []) =>
    nodes.every(isConstant);

  function within(set: Set<AstNode>, node: AstNode, test: () => boolean) {
    if (set.has(node)) return false;
    set.add(node);
    const result = test();
    set.delete(node);
    return result;
  }

  function returnsConstant({ body }: FunctionNode): boolean {
    if (body.type !== "BlockStatement") return isConstant(body);
    const [statement, ...rest] = body.body ?? [];
    return (
      !statement ||
      (rest.length === 0 &&
        statement.type === "ReturnStatement" &&
        isConstant((statement as ParentNode).argument))
    );
  }

  function isConstantCall({ callee, arguments: args = [] }: AstNode): boolean {
    if (!callee) return false;
    if (effectMemberOf(context, callee, EFFECT_FAILURES))
      return args.every((error) =>
        error.type === "NewExpression" || error.type === "CallExpression"
          ? every(error.arguments)
          : isConstant(error),
      );
    const named = callee.type === "CallExpression" ? callee.callee : callee;
    if (named && effectMemberOf(context, named, EFFECT_FUNCTIONS))
      return isConstant(args[0]);
    if (effectMemberOf(context, callee, EFFECTS_OF_THEIR_ARGUMENTS))
      return every(args);
    if (callee.type !== "Identifier") return false;
    const helper = constOf(definitionOf(context, callee))?.init;
    return (
      isFunction(helper) &&
      every(args) &&
      within(calledWithConstants, helper, () => returnsConstant(helper))
    );
  }

  function isConstant(node?: AstNode | null): boolean {
    if (!node) return true;
    const parent = node as ParentNode;
    switch (node.type) {
      case "Literal":
        return true;
      case "TSAsExpression":
      case "TSSatisfiesExpression":
        return isConstant(parent.expression);
      case "UnaryExpression":
        return isConstant(parent.argument);
      case "ArrayExpression":
        return every(parent.elements);
      case "ObjectExpression":
        return (parent.properties ?? []).every(
          ({ type, value }) =>
            type === "Property" && isConstant(value as AstNode),
        );
      case "Identifier": {
        if (node.name === "undefined") return true;
        const definition = definitionOf(context, node);
        if (definition?.type === "Parameter")
          return calledWithConstants.has(definition.node);
        const { id, init } = constOf(definition) ?? {};
        return (
          id?.type === "Identifier" &&
          init !== undefined &&
          within(reading, init, () => isConstant(init))
        );
      }
      case "MemberExpression":
        return effectModule(context, node.object) === undefined
          ? isConstant(node.object)
          : effectMemberOf(context, node, CONSTANT_EFFECTS);
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        return returnsConstant(node as FunctionNode);
      case "CallExpression":
        return isConstantCall(node);
      case "NewExpression":
        return (
          node.callee?.type === "Identifier" &&
          COLLECTIONS.has(node.callee.name as string) &&
          every(node.arguments)
        );
      default:
        return false;
    }
  }

  return isConstant;
}

const SUCCEED: ReadonlySet<string> = new Set(["succeed"]);

function serviceObject(
  context: Context,
  { callee, arguments: args = [] }: AstNode,
): { service: string; object: AstNode } | undefined {
  const isOf =
    callee?.type === "MemberExpression" &&
    propertyName(callee.property, callee.computed) === "of";
  if (!callee || !(isOf || effectMemberOf(context, callee, SUCCEED)))
    return undefined;
  const [tag, object] = isOf ? [callee.object, args[0]] : args;
  const service = tag?.type === "MemberExpression" ? tag.property : tag;
  return object?.type === "ObjectExpression" &&
    service?.type === "Identifier" &&
    /^[A-Z]/u.test(service.name as string)
    ? { service: service.name as string, object }
    : undefined;
}

export const noInertService: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a member of a service object, in a file that one host loads, that gives the same answer on each read, beyond the ones that host-reads.ts allows the file.",
    },
    messages: {
      inert:
        "`{{service}}.{{member}}` always gives the same answer, so its reader cannot tell that this host does not have it. If the host lacks the whole capability, make the tag an Option and give Option.none(). If it lacks one action, make that member an Option. If only one host uses the service, move its tag to the folder of that host.",
      ...heldMessages,
    },
    schema: heldOption("services"),
  },
  create(context) {
    const zone = zoneOfFile(context.filename);
    if (zone !== "desktop" && zone !== "mobile") return {};
    const { services: list = [] } = (context.options[0] ?? {}) as {
      services?: readonly InertService[];
    };
    const isConstant = constantTest(context);
    const found = new Map<string, Site[]>();
    return {
      CallExpression(node) {
        const given = serviceObject(context, node);
        if (!given) return;
        const { service, object } = given;
        const { properties } = object as AstNode & {
          properties: readonly (AstNode & { key?: AstNode })[];
        };
        for (const property of properties) {
          const member = propertyName(property.key, property.computed);
          if (member !== undefined && isConstant(property.value as AstNode))
            found.set(service, [
              ...(found.get(service) ?? []),
              { node: property, data: { service, member } },
            ]);
        }
      },
      "Program:exit"(program) {
        const held = new Map(
          list
            .filter(({ file }) =>
              matchesWorkspaceGlob(context.filename, [file]),
            )
            .map(({ service, members, ...entry }) => [
              service,
              { ...entry, count: members },
            ]),
        );
        reportBeyondHeld(context, program, { messageId: "inert", found, held });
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
    "no-inert-service": noInertService,
    "no-file-url-pathname": noFileUrlPathname,
    "no-fresh-root-unmount": noFreshRootUnmount,
  },
};
