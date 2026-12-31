import { sep } from "node:path";

import type {
  AstNode,
  Context,
  Definition,
  OxcNode,
  Rule,
} from "./oxlint-ast.ts";
import {
  constOf,
  declaredName,
  definitionOf,
  importOf,
  isAstNode,
  isMemberOf,
  resolveSource,
  subjectOf,
} from "./oxlint-ast.ts";
import { hostWritingOf } from "./oxlint-package-writing.ts";

const TEST_FUNCTIONS = new Set(["it", "test"]);
const EFFECT_TESTERS = new Set(["effect", "live", "layer", "prop"]);
const REAL_TIMERS = new Set([
  "setTimeout",
  "setInterval",
  "setImmediate",
  "delay",
  "sleep",
  "yieldToMain",
]);
const REAL_TIME_HOSTS = new Set(["globalThis", "window", "activeWindow"]);
const isViTimer = (name: string) => /Timers|SystemTime/.test(name);
const VI_POLLS = new Set(["waitFor", "waitUntil"]);
const ZERO_DURATION =
  /^\s*0+(?:\.0+)?\s*(?:(?:nano|micro|milli)s?|seconds?|minutes?|hours?|days?|weeks?)?\s*$/u;

const EFFECT_NAMESPACE_MODULES = new Set(["effect"]);
const EFFECT_MODULES = new Set([
  "effect/Effect",
  "@zotlit/plugin-kernel/effect-runtime.ts",
  "#effect-runtime.ts",
]);

const isRun = (name: string) => name.startsWith("run");

interface RunNames {
  readonly namespaces: Set<string>;
  readonly functions: Set<string>;
}

interface ImportSpecifier {
  readonly type: string;
  readonly local: { readonly name: string };
  readonly imported?: {
    readonly type: string;
    readonly name?: string;
    readonly value?: string;
  };
}

const WRAPPER_NAMESPACE_MODULE =
  /\/plugin-kernel\/src\/effect(?:-worker)?\.ts$/u;
const WRAPPER_MODULE = /\/plugin-kernel\/src\/effect(?:-worker)?-runtime\.ts$/u;

function runModule(
  source: string,
  path: string,
): "namespace" | "functions" | undefined {
  if (
    EFFECT_NAMESPACE_MODULES.has(source) ||
    WRAPPER_NAMESPACE_MODULE.test(path)
  )
    return "namespace";
  if (EFFECT_MODULES.has(source) || WRAPPER_MODULE.test(path))
    return "functions";
  return undefined;
}

function collectRunNames(
  module: ReturnType<typeof runModule>,
  specifiers: readonly ImportSpecifier[],
  names: RunNames,
): void {
  for (const specifier of specifiers) {
    const imported = specifier.imported?.name ?? specifier.imported?.value;
    if (module === "namespace") {
      if (specifier.type === "ImportSpecifier" && imported === "Effect")
        names.namespaces.add(specifier.local.name);
    } else if (module === "functions") {
      if (specifier.type === "ImportNamespaceSpecifier")
        names.namespaces.add(specifier.local.name);
      else if (
        specifier.type === "ImportSpecifier" &&
        typeof imported === "string" &&
        isRun(imported)
      )
        names.functions.add(specifier.local.name);
    }
  }
}

function isEffectRun(
  context: Context,
  callee: AstNode | undefined,
  names: RunNames,
): boolean {
  const seen = new Set<AstNode>();
  for (let at = callee; at && !seen.has(at);) {
    seen.add(at);
    if (isMemberOf(at, names.namespaces, isRun)) return true;
    if (at.type !== "Identifier") return false;
    if (names.functions.has(at.name as string)) return true;
    const alias = constOf(definitionOf(context, at));
    at = alias?.id.type === "Identifier" ? alias.init : undefined;
  }
  return false;
}

const TEST_MODULES = new Set(["vitest", "@effect/vitest"]);
const VITEST_WRAPPER = "/plugin-kernel/src/effect-vitest.ts";

type CaseKind = "plain" | "effect";

interface Tester {
  readonly module?: boolean;
  readonly suite?: boolean;
  readonly kind?: CaseKind;
}

type Expression = AstNode & {
  readonly expression?: Expression;
  readonly argument?: Expression;
  readonly source?: AstNode;
  readonly body?: Expression | readonly Expression[];
  readonly properties?: readonly (AstNode & {
    readonly key?: AstNode;
    readonly value?: AstNode;
  })[];
};

const TRANSPARENT = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "ParenthesizedExpression",
]);
const FUNCTIONS = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "FunctionDeclaration",
]);

function exported(name: string | undefined, testModule: boolean): Tester {
  if (TEST_FUNCTIONS.has(name!)) return { kind: "plain" };
  if (!testModule) return {};
  if (name === "*") return { module: true };
  if (name === "layer") return { suite: true };
  return EFFECT_TESTERS.has(name!) ? { kind: "effect" } : {};
}

function member(base: Tester, name: string | undefined): Tester {
  if (base.module) return exported(name, true);
  if (!base.kind) return base;
  if (!EFFECT_TESTERS.has(name!)) return base;
  return {
    suite: base.suite || name === "layer",
    kind: base.kind === "plain" ? "effect" : base.kind,
  };
}

function onlyCall(node: Expression): Expression | undefined {
  const body = node.body as Expression | undefined;
  const statements =
    body?.type === "BlockStatement"
      ? (body.body as readonly Expression[])
      : undefined;
  if (statements && statements.length !== 1) return undefined;
  const statement = statements?.[0];
  const call = statement ? (statement.argument ?? statement.expression) : body;
  return call?.type === "CallExpression" ? call : undefined;
}

const isTestModule = (context: Context, source: unknown) =>
  typeof source === "string" &&
  (TEST_MODULES.has(source) ||
    resolveSource(source, context.filename).endsWith(VITEST_WRAPPER));

function tester(context: Context, expression: AstNode | undefined): Tester {
  const seen = new Set<AstNode>();
  const named = (node: Expression): Tester => {
    const definition = definitionOf(context, node);
    if (!definition)
      return node.name === "layer"
        ? { suite: true }
        : exported(node.name as string, false);
    const imported = importOf(definition);
    if (imported)
      return exported(
        imported.name === "default" ? (node.name as string) : imported.name,
        isTestModule(context, imported.source),
      );
    let traced: Tester = {};
    const alias = constOf(definition);
    if (alias?.id.type === "Identifier") traced = resolve(alias.init);
    else if (alias) {
      const property = (alias.id as Expression).properties?.find(
        (each) => each.value === definition.name,
      );
      if (property) traced = member(resolve(alias.init), keyName(property.key));
    } else if (definition.type === "FunctionName")
      traced = resolve(definition.node);
    else if (definition.type === "Parameter") {
      const call = definition.node.parent;
      if (
        call?.type === "CallExpression" &&
        call.arguments?.includes(definition.node)
      ) {
        if (resolve(call.callee).suite) traced = { kind: "plain" };
        // The callback of rows.filter((it) => …) takes a value; a suite has its name before the callback.
        else if (
          call.callee?.type === "MemberExpression" &&
          call.arguments[0] === definition.node
        )
          return {};
      }
    }
    return traced.kind || traced.module || traced.suite
      ? traced
      : exported(node.name as string, false);
  };
  const resolve = (node: Expression | undefined): Tester => {
    if (!node || seen.has(node)) return {};
    seen.add(node);
    if (node.type === "Identifier") return named(node);
    if (node.type === "MemberExpression")
      return member(resolve(node.object), keyName(node.property));
    if (node.type === "CallExpression") return resolve(node.callee);
    if (node.type === "AwaitExpression") return resolve(node.argument);
    if (TRANSPARENT.has(node.type)) return resolve(node.expression);
    if (node.type === "ImportExpression")
      return isTestModule(context, node.source?.value) ? { module: true } : {};
    if (FUNCTIONS.has(node.type)) return resolve(onlyCall(node)?.callee);
    return {};
  };
  return resolve(expression);
}

function keyName(node: AstNode | undefined): string | undefined {
  const name = node?.type === "Identifier" ? node.name : node?.value;
  return typeof name === "string" ? name : undefined;
}

function enclosingCase(context: Context, node: AstNode): CaseKind | undefined {
  for (let child = node, parent = node.parent; parent;) {
    if (parent.type === "CallExpression" && parent.arguments?.includes(child)) {
      const { kind } = tester(context, parent.callee);
      if (kind) return kind;
    }
    child = parent;
    parent = parent.parent;
  }
  return undefined;
}

export const noEffectRunInTest: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Rejects a call of an Effect run function in a plain test case; it.effect runs the Effect. The rule reads the test function and the run function through their bindings: an import under another name, a const alias, a destructured name, a function that only calls a test function, and the parameter of a layer block. The test of a module that exports the run functions (X.test.ts beside X.ts) calls the run functions it imports from that module.",
    },
    messages: {
      run: "Write this case with it.effect from @effect/vitest and yield* the Effect; it runs on the TestClock.",
    },
    schema: [],
  },
  create(context) {
    const names: RunNames = { namespaces: new Set(), functions: new Set() };
    const subject = subjectOf(context.filename);
    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") return;
        const path = resolveSource(node.source.value, context.filename);
        if (path === subject) return;
        collectRunNames(
          runModule(node.source.value, path),
          node.specifiers,
          names,
        );
      },
      CallExpression(node) {
        if (
          isEffectRun(context, node.callee, names) &&
          enclosingCase(context, node) === "plain"
        )
          context.report({ node, messageId: "run" });
      },
    };
  },
};

export const noLiveTest: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects the live test function of @effect/vitest: it.live, an import of live, and live taken from a test function or from the parameter of a layer block.",
    },
    messages: {
      live: "Write it.effect: the case can await real servers, files and processes. Put only the step that sleeps or reads the time for one of them in TestClock.withLive(step) from effect/testing (policies/test-timing.md).",
    },
    schema: [],
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (!isTestModule(context, node.source.value)) return;
        for (const specifier of node.specifiers)
          if (
            specifier.type === "ImportSpecifier" &&
            keyName(specifier.imported) === "live"
          )
            context.report({ node: specifier, messageId: "live" });
      },
      MemberExpression(node) {
        if (keyName(node.property) !== "live") return;
        const { kind, module } = tester(context, node.object);
        if (kind || module) context.report({ node, messageId: "live" });
      },
      ObjectPattern(node) {
        const live = node.properties.find(
          (property) =>
            property.type === "Property" && keyName(property.key) === "live",
        );
        const holder = node.parent as Definition["node"];
        if (!live) return;
        const { kind, module } = tester(context, holder.init ?? undefined);
        const inLayer =
          FUNCTIONS.has(holder.type) &&
          holder.parent?.type === "CallExpression" &&
          tester(context, holder.parent.callee).suite;
        if (kind || module || inLayer)
          context.report({ node: live, messageId: "live" });
      },
    };
  },
};

function memberName(
  context: Context,
  node: AstNode | undefined,
  object: string,
): string | undefined {
  return node?.type === "MemberExpression" &&
    !node.computed &&
    declaredName(context, node.object) === object &&
    node.property?.type === "Identifier" &&
    typeof node.property.name === "string"
    ? node.property.name
    : undefined;
}

function isRealTimer(context: Context, callee: AstNode | undefined): boolean {
  return (
    REAL_TIMERS.has(declaredName(context, callee)!) ||
    isMemberOf(callee, REAL_TIME_HOSTS, (name) => REAL_TIMERS.has(name)) ||
    isViTimer(memberName(context, callee, "vi") ?? "")
  );
}

function isZeroAdjust(context: Context, node: AstNode): boolean {
  if (memberName(context, node.callee, "TestClock") !== "adjust") return false;
  const duration = node.arguments?.[0];
  if (duration?.type === "Literal")
    return (
      duration.value === 0 ||
      (typeof duration.value === "string" && ZERO_DURATION.test(duration.value))
    );
  return memberName(context, duration, "Duration") === "zero";
}

const VI_ADVANCES = new Set([
  "advanceTimersByTime",
  "advanceTimersByTimeAsync",
]);

function isEmptyBlock(node: unknown): boolean {
  const block = node as { readonly type?: string; readonly body?: unknown[] };
  return block?.type === "BlockStatement" && block.body?.length === 0;
}

function isFakeTimerFlush(context: Context, node: AstNode): boolean {
  const first = node.arguments?.[0];
  const method = memberName(context, node.callee, "vi");
  if (VI_ADVANCES.has(method!))
    return first?.type === "Literal" && first.value === 0;
  return (
    method === "waitFor" &&
    (first?.type === "ArrowFunctionExpression" ||
      first?.type === "FunctionExpression") &&
    isEmptyBlock((first as { readonly body?: unknown }).body)
  );
}

function isPoll(context: Context, callee: AstNode | undefined): boolean {
  return (
    VI_POLLS.has(memberName(context, callee, "vi")!) ||
    memberName(context, callee, "expect") === "poll"
  );
}

function countedYields(context: Context, node: AstNode): boolean {
  if (memberName(context, node.callee, "Effect") !== "repeat") return false;
  const args = node.arguments ?? [];
  const options: Expression | undefined = args.at(-1);
  const keys = options?.properties?.map((property) => keyName(property.key));
  if (
    !keys?.includes("times") ||
    keys.includes("until") ||
    keys.includes("while")
  )
    return false;
  if (args.length === 2)
    return memberName(context, args[0], "Effect") === "yieldNow";
  const pipe = node.parent;
  if (pipe?.type !== "CallExpression") return false;
  const { callee } = pipe;
  if (callee?.type === "MemberExpression" && memberKey(callee) === "pipe")
    return (
      pipe.arguments?.[0] === node &&
      memberName(context, callee.object, "Effect") === "yieldNow"
    );
  return (
    declaredName(context, callee) === "pipe" &&
    pipe.arguments?.[1] === node &&
    memberName(context, pipe.arguments[0], "Effect") === "yieldNow"
  );
}

const turns = (count: number) =>
  `for (let turn = 0; turn < ${count}; turn++) yield* Effect.yieldNow;`;

const existingWaits: readonly [string, string[]][] = [
  ["/apps/obsidian/src/mobile/open-attachment.test.ts", [turns(20)]],
  [
    "/packages/account/src/core/account-failures.test.ts",
    ["Effect.repeat(Effect.yieldNow, { times: 20 })"],
  ],
  [
    "/packages/plugin-services/src/__fixtures__/library-source.ts",
    [turns(20), turns(20)],
  ],
  [
    "/packages/plugin-services/src/obsidian/library-source/focus.test.ts",
    [turns(10)],
  ],
  [
    "/packages/plugin-services/src/obsidian/library-source/library-stream.test.ts",
    [turns(10)],
  ],
  [
    "/packages/plugin-services/src/obsidian/library-source/schedule.test.ts",
    [turns(10)],
  ],
];

export const noRealTimerInEffectTest: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require the TestClock for time and a signal for completion inside an it.effect case: no real timer, no vi.waitFor, vi.waitUntil or expect.poll, and no zero TestClock.adjust, zero fake-timer advance, empty vi.waitFor or counted Effect.yieldNow waits in a test file.",
    },
    messages: {
      timer:
        "An it.effect case runs on the TestClock: sleep with Effect.sleep and advance with TestClock.adjust, or await a Queue or Deferred the code signals. A step that waits on a real server, file or process sleeps with TestClock.withLive(Effect.sleep(…)).",
      poll: "An it.effect case waits on a signal: take a Deferred, Queue, Latch or SubscriptionRef that the fake offers, then assert. A step that polls a real server, file or process repeats an Effect in TestClock.withLive(step).",
      yields:
        "Await a completion signal such as a Deferred or Queue instead of counting Effect.yieldNow turns (policies/test-timing.md).",
      timerFlush:
        "A zero timer advance or an empty vi.waitFor flushes the scheduler instead of waiting for completion: await the promise or event the operation signals, or advance the fake timers past the deadline the code armed.",
      flush:
        "A zero TestClock.adjust flushes the scheduler instead of waiting for completion: take the Deferred, Queue, Latch or SubscriptionRef the operation signals, or advance the clock past the sleep the fake armed.",
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename.split(sep).join("/");
    const remaining = existingWaits
      .find(([path]) => filename.endsWith(path))?.[1]
      .slice();
    const checkWait = (node: OxcNode) => {
      const index = remaining?.indexOf(context.sourceCode.getText(node)) ?? -1;
      if (index < 0) context.report({ node, messageId: "yields" });
      else remaining?.splice(index, 1);
    };
    return {
      ForStatement(node) {
        if (
          node.test?.type !== "BinaryExpression" ||
          node.update?.type !== "UpdateExpression" ||
          node.test.left.type !== "Identifier" ||
          node.update.argument.type !== "Identifier" ||
          node.test.left.name !== node.update.argument.name ||
          node.test.right.type !== "Literal"
        )
          return;
        const body =
          node.body.type === "BlockStatement" && node.body.body.length === 1
            ? node.body.body[0]
            : node.body;
        if (
          body?.type === "ExpressionStatement" &&
          body.expression.type === "YieldExpression" &&
          memberName(
            context,
            body.expression.argument ?? undefined,
            "Effect",
          ) === "yieldNow"
        )
          checkWait(node);
      },
      CallExpression(node) {
        if (countedYields(context, node)) return checkWait(node);
        if (isZeroAdjust(context, node))
          return context.report({ node, messageId: "flush" });
        if (isFakeTimerFlush(context, node))
          return context.report({ node, messageId: "timerFlush" });
        const messageId = isRealTimer(context, node.callee)
          ? "timer"
          : isPoll(context, node.callee)
            ? "poll"
            : undefined;
        if (messageId && enclosingCase(context, node) === "effect")
          context.report({ node, messageId });
      },
    };
  },
};

type TsNode = AstNode & {
  readonly expression?: TsNode;
  readonly typeAnnotation?: TsNode;
  readonly indexType?: TsNode;
  readonly literal?: TsNode;
};

function isServiceType(node: TsNode | undefined): boolean {
  if (node?.type !== "TSIndexedAccessType") return false;
  const index = node.indexType;
  return index?.type === "TSLiteralType" && index.literal?.value === "Service";
}

function castObject(node: TsNode | undefined): boolean {
  let at = node;
  while (at?.type === "TSAsExpression" || at?.type === "TSSatisfiesExpression")
    at = at.expression;
  return at?.type === "ObjectExpression";
}

export const serviceStub: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        'Build a fake service with stubService, not `as Tag["Service"]`.',
    },
    messages: {
      stub: 'Build the fake with stubService<Tag["Service"]>("Tag", { … }) from @zotlit/plugin-kernel/__fixtures__/service-stub.ts: it checks each member and names a missing one when read. A package below @zotlit/plugin-kernel builds it with Tag.of({ … }) or Layer.mock(Tag, { … }).',
    },
    schema: [],
  },
  create(context) {
    return {
      TSAsExpression(node) {
        const value: unknown = node;
        if (!isAstNode(value)) return;
        const cast: TsNode = value;
        if (cast.parent?.type === "TSAsExpression") return;
        if (isServiceType(cast.typeAnnotation) && castObject(cast.expression))
          context.report({ node, messageId: "stub" });
      },
    };
  },
};

function isServiceStubCase(cast: TsNode): boolean {
  return isServiceType(cast.typeAnnotation) && castObject(cast.expression);
}

const isHostModule = (source: string, importer: string) =>
  source === "obsidian" ||
  /\/src\/obsidian-[^/]+$/u.test(resolveSource(source, importer));

function takesFake(
  callee: AstNode | undefined,
  names: { readonly layer: Set<string>; readonly effect: Set<string> },
): boolean {
  if (callee?.type === "CallExpression") return takesFake(callee.callee, names);
  if (callee?.type === "Identifier") {
    const name = callee.name as string;
    return (
      name === "layerHost" ||
      name === "layerHostApp" ||
      /^layer\w*From$/.test(name)
    );
  }
  return (
    isMemberOf(
      callee,
      names.layer,
      (name) => name === "succeed" || name === "mock",
    ) ||
    isMemberOf(callee, names.effect, (name) => name === "provideService") ||
    (callee?.type === "MemberExpression" &&
      callee.object?.type === "Identifier" &&
      /^[A-Z]/.test(callee.object.name as string) &&
      callee.property?.type === "Identifier" &&
      callee.property.name === "of")
  );
}

function castValue(node: TsNode | undefined): TsNode | undefined {
  let at = node;
  while (
    at?.type === "TSAsExpression" ||
    at?.type === "TSSatisfiesExpression" ||
    at?.type === "ParenthesizedExpression"
  )
    at = at.expression;
  return at;
}

function typeNames(node: unknown, names: string[] = []): string[] {
  if (!node || typeof node !== "object") return names;
  if (Array.isArray(node)) {
    for (const child of node) typeNames(child, names);
    return names;
  }
  const type = node as TsNode & {
    readonly typeName?: TsNode & { readonly left?: TsNode };
    readonly exprName?: TsNode;
  };
  if (type.type === "TSTypeReference") {
    let id = type.typeName;
    while (id?.type === "TSQualifiedName") id = id.left;
    if (id?.type === "Identifier") names.push(id.name as string);
  }
  for (const [key, child] of Object.entries(type))
    if (key !== "parent" && child && typeof child === "object")
      typeNames(child, names);
  return names;
}

function hasServiceIndex(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(hasServiceIndex);
  if (isServiceType(node as TsNode)) return true;
  return Object.entries(node).some(
    ([key, child]) =>
      key !== "parent" &&
      child &&
      typeof child === "object" &&
      hasServiceIndex(child),
  );
}

export const typedFake: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Build a test fake with its real type, not behind a cast.",
    },
    messages: {
      layer:
        "Give the layer a typed fake: Layer.mock(Tag, { … }) or Layer.succeed(Tag, Tag.of({ … })); a capability layer takes its in-memory source (Memory…) or layerHostApp(app).",
      host: "Type this Obsidian fake: a capability test layer (layerHostApp, Memory…) for Effect code, stubService<T>(name, { … }) from @zotlit/plugin-kernel/__fixtures__/service-stub.ts for an object with members, or a type annotation for plain data.",
      service:
        "Build this fake with stubService<T>(name, { … }) from @zotlit/plugin-kernel/__fixtures__/service-stub.ts, or Layer.mock(Tag, { … }) where a layer takes it: the type check of lint holds each member to the real shape.",
      never:
        "`as never` hides the fake's type: build it with stubService<T>(name, { … }), Layer.mock(Tag, { … }) or a typed value, so the type check of lint holds it to the real shape.",
      serviceTyped:
        "Give this fake its real type: `{ … } satisfies Partial<T> as T`, a typed factory of the package, or Layer.mock(Tag, { … }) where a layer takes it. The type check of lint then holds each member to the real shape.",
      hostTyped:
        "Type this Obsidian fake: a capability test layer (layerHostApp, Memory…) for Effect code, `{ … } satisfies Partial<T> as T` or a typed factory of the package for an object with members, or a type annotation for plain data.",
      neverTyped:
        "`as never` hides the fake's type: write `{ … } satisfies Partial<T> as T`, a typed factory of the package or a typed value, so the type check of lint holds each member to the real shape.",
    },
    schema: [
      {
        type: "object",
        properties: { stubService: { type: "boolean" } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { stubService = false } = (context.options[0] ?? {}) as {
      stubService?: boolean;
    };
    const names = { layer: new Set<string>(), effect: new Set<string>() };
    const host = new Set<string>();
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        for (const specifier of node.specifiers as readonly ImportSpecifier[]) {
          const imported =
            specifier.imported?.name ?? specifier.imported?.value;
          if (isHostModule(source, context.filename))
            host.add(specifier.local.name);
          if (node.importKind === "type") continue;
          if (source === "effect" && imported === "Layer")
            names.layer.add(specifier.local.name);
          else if (source === "effect" && imported === "Effect")
            names.effect.add(specifier.local.name);
          else if (specifier.type === "ImportNamespaceSpecifier") {
            if (source === "effect/Layer")
              names.layer.add(specifier.local.name);
            if (source === "effect/Effect")
              names.effect.add(specifier.local.name);
          }
        }
      },
      TSAsExpression(node) {
        const value: unknown = node;
        if (!isAstNode(value)) return;
        const cast: TsNode = value;
        if (cast.parent?.type === "TSAsExpression") return;
        const target = cast.typeAnnotation;
        if (
          target?.type === "TSUnknownKeyword" ||
          target?.type === "TSAnyKeyword" ||
          (target?.type === "TSTypeReference" &&
            (target as TsNode & { typeName?: TsNode }).typeName?.name ===
              "const")
        )
          return;
        if (isServiceStubCase(cast)) return;
        let argument: AstNode = cast;
        let parent = cast.parent;
        while (
          parent?.type === "ParenthesizedExpression" ||
          parent?.type === "TSSatisfiesExpression"
        ) {
          argument = parent;
          parent = parent.parent;
        }
        if (
          parent?.type === "Property" &&
          parent.value === argument &&
          parent.parent
        ) {
          argument = parent.parent;
          parent = argument.parent;
        }
        if (
          parent?.type === "CallExpression" &&
          parent.arguments?.includes(argument) &&
          takesFake(parent.callee, names)
        )
          return context.report({ node, messageId: "layer" });
        if (castValue(cast.expression)?.type !== "ObjectExpression") return;
        if (!stubService && cast.expression?.type === "TSSatisfiesExpression")
          return;
        const referenced = typeNames(target);
        if (referenced.some((name) => host.has(name)))
          return context.report({
            node,
            messageId: stubService ? "host" : "hostTyped",
          });
        if (
          hasServiceIndex(target) ||
          referenced.some((name) => name.endsWith("Deps"))
        )
          return context.report({
            node,
            messageId: stubService ? "service" : "serviceTyped",
          });
        if (target?.type === "TSNeverKeyword")
          context.report({
            node,
            messageId: stubService ? "never" : "neverTyped",
          });
      },
    };
  },
};

const NOTICE_MODULES = new Set([
  "@zotlit/obsidian-kit/notice.ts",
  "@zotlit/obsidian-kit/toast.ts",
  "#notice.ts",
  "#toast.ts",
]);

export const noNoticeMock: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description: "Observe notices through the Notifier, not a module mock.",
    },
    messages: {
      mock: "{{insteadOfNoticeMock}} (policies/ui-seams.md).",
    },
    schema: [],
  },
  create(context) {
    const { insteadOfNoticeMock } = hostWritingOf(context);
    return {
      CallExpression(node) {
        const source = node.arguments?.[0] as AstNode | undefined;
        const method = memberName(context, node.callee, "vi");
        if (
          (method === "mock" || method === "doMock") &&
          source?.type === "Literal" &&
          NOTICE_MODULES.has(source.value as string)
        )
          context.report({
            node,
            messageId: "mock",
            data: { insteadOfNoticeMock },
          });
      },
    };
  },
};

/** The tests whose subject is the logger of a runtime. */
const LOGGER_TESTS = [
  "effect-log.test.ts",
  "effect-runtime.test.ts",
  "effect-worker-runtime.test.ts",
  "worker/effect-log-port.test.ts",
].map((name) => `/packages/plugin-kernel/src/${name}`);

function memberKey(node: AstNode): string | undefined {
  return node.computed && node.property?.type !== "Literal"
    ? undefined
    : keyName(node.property);
}

/** The module of Effect that the expression names, and "" for Effect's root namespace. */
function effectModule(
  context: Context,
  node: AstNode | undefined,
  seen = new Set<AstNode>(),
): string | undefined {
  if (!node || seen.has(node)) return undefined;
  seen.add(node);
  if (node.type === "MemberExpression")
    return effectModule(context, node.object, seen) === ""
      ? memberKey(node)
      : undefined;
  if (node.type !== "Identifier") return undefined;
  const definition = definitionOf(context, node);
  const alias = constOf(definition);
  if (alias?.id.type === "Identifier")
    return effectModule(context, alias.init, seen);
  const imported = importOf(definition);
  if (imported?.source === "effect")
    return imported.name === "*" ? "" : imported.name;
  return imported?.name === "*" && imported.source.startsWith("effect/")
    ? imported.source.slice("effect/".length)
    : undefined;
}

const setsLoggers = (module: string | undefined, name: string | undefined) =>
  (module === "Logger" && (name === "layer" || name === "CurrentLoggers")) ||
  (module === "References" && name === "CurrentLoggers");

export const noLocalLogger: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Rejects Logger.layer and CurrentLoggers in a test or a fixture of a plugin, through an import under another name, a const alias and a destructured name. Logger.make passes: a fake sink needs it. The four tests of packages/plugin-kernel whose subject is the logger of a runtime set it.",
    },
    messages: {
      local:
        "Capture plugin logs with captureLogRecords, forwardLogRecords or capturedLogQueue from @zotlit/plugin-kernel/__fixtures__/log-capture.ts, and Companion logs with replaceLogSink from apps/zotero/src/kit/log.ts. A local logger sees only the Effect that it is supplied to, so it misses the records of callbacks and other runtimes.",
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename.split(sep).join("/");
    if (LOGGER_TESTS.some((test) => filename.endsWith(test))) return {};
    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (node.importKind === "type" || !source.startsWith("effect/")) return;
        const specifiers: readonly ImportSpecifier[] = node.specifiers;
        for (const { imported } of specifiers)
          if (
            setsLoggers(
              source.slice("effect/".length),
              imported?.name ?? imported?.value,
            )
          )
            context.report({ node, messageId: "local" });
      },
      MemberExpression(node) {
        const member = node as AstNode;
        if (
          setsLoggers(effectModule(context, member.object), memberKey(member))
        )
          context.report({ node, messageId: "local" });
      },
      VariableDeclarator(node) {
        const { id, init } = node as { id: Expression; init: AstNode | null };
        if (id.type !== "ObjectPattern" || !init) return;
        const module = effectModule(context, init);
        if (id.properties?.some(({ key }) => setsLoggers(module, keyName(key))))
          context.report({ node, messageId: "local" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-effect-tests" },
  rules: {
    "no-effect-run-in-test": noEffectRunInTest,
    "no-live-test": noLiveTest,
    "no-local-logger": noLocalLogger,
    "no-notice-mock": noNoticeMock,
    "no-real-timer-in-effect-test": noRealTimerInEffectTest,
    "service-stub": serviceStub,
    "typed-fake": typedFake,
  },
};
