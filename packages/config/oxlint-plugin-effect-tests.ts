import { sep } from "node:path";

import type { AstNode, Rule } from "./oxlint-ast.ts";
import { importedLocals, isMemberOf, resolveSource } from "./oxlint-ast.ts";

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
const TEST_FILE = /\.test(?=\.[cm]?tsx?$)/u;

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

function isEffectRun(callee: AstNode | undefined, names: RunNames): boolean {
  return (
    isMemberOf(callee, names.namespaces, isRun) ||
    (callee?.type === "Identifier" &&
      names.functions.has(callee.name as string))
  );
}

const TEST_MODULES = new Set(["vitest", "@effect/vitest"]);

function collectTestNames(
  node: AstNode & {
    readonly source?: { readonly value?: unknown };
    readonly specifiers?: readonly ImportSpecifier[];
  },
  names: Set<string>,
): void {
  if (!TEST_MODULES.has(node.source?.value as string)) return;
  for (const specifier of node.specifiers ?? []) {
    const imported = specifier.imported?.name ?? specifier.imported?.value;
    if (
      specifier.type === "ImportSpecifier" &&
      typeof imported === "string" &&
      TEST_FUNCTIONS.has(imported)
    )
      names.add(specifier.local.name);
  }
}

function caseKind(
  callee: AstNode | undefined,
  names: ReadonlySet<string> = TEST_FUNCTIONS,
): "plain" | "effect" | "live" | undefined {
  let node = callee;
  let kind: "plain" | "effect" | "live" = "plain";
  while (node) {
    if (node.type === "Identifier")
      return names.has(node.name as string) ? kind : undefined;
    if (node.type === "MemberExpression") {
      const name = node.property?.name as string;
      if (name === "live") kind = "live";
      else if (EFFECT_TESTERS.has(name) && kind === "plain") kind = "effect";
      node = node.object;
    } else if (node.type === "CallExpression") node = node.callee;
    else return undefined;
  }
  return undefined;
}

function enclosingCase(
  node: AstNode,
  names?: ReadonlySet<string>,
): ReturnType<typeof caseKind> {
  for (let child = node, parent = node.parent; parent;) {
    if (parent.type === "CallExpression" && parent.arguments?.includes(child)) {
      const kind = caseKind(parent.callee, names);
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
        "Rejects a call of an Effect run function in a plain test case; it.effect and it.live run the Effect. The test of a module that exports the run functions (X.test.ts beside X.ts) calls the run functions it imports from that module.",
    },
    messages: {
      run: "Write this case with it.effect from @effect/vitest and yield* the Effect; it runs on the TestClock. A case on real external async is an it.live case.",
    },
    schema: [],
  },
  create(context) {
    const names: RunNames = { namespaces: new Set(), functions: new Set() };
    const subject = context.filename
      .split(sep)
      .join("/")
      .replace(TEST_FILE, "");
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
        if (isEffectRun(node.callee, names) && enclosingCase(node) === "plain")
          context.report({ node, messageId: "run" });
      },
    };
  },
};

interface TestNames {
  readonly vi: Set<string>;
  readonly expect: Set<string>;
  readonly TestClock: Set<string>;
  readonly Duration: Set<string>;
}

const testNames = (): TestNames => ({
  vi: new Set(["vi"]),
  expect: new Set(["expect"]),
  TestClock: new Set(["TestClock"]),
  Duration: new Set(["Duration"]),
});

const isEffectSource = (source: string) =>
  source === "effect" || source.startsWith("effect/");

function collectTestHelpers(
  node: Parameters<typeof importedLocals>[0],
  names: TestNames,
): void {
  for (const name of ["vi", "expect"] as const)
    for (const local of importedLocals(
      node,
      (source) => TEST_MODULES.has(source),
      name,
    ))
      names[name].add(local);
  for (const name of ["TestClock", "Duration"] as const)
    for (const local of importedLocals(node, isEffectSource, name))
      names[name].add(local);
}

function isRealTimer(callee: AstNode | undefined, names: TestNames): boolean {
  return (
    (callee?.type === "Identifier" && REAL_TIMERS.has(callee.name as string)) ||
    isMemberOf(callee, REAL_TIME_HOSTS, (name) => REAL_TIMERS.has(name)) ||
    isMemberOf(callee, names.vi, isViTimer)
  );
}

function isZeroAdjust(node: AstNode, names: TestNames): boolean {
  if (!isMemberOf(node.callee, names.TestClock, (name) => name === "adjust"))
    return false;
  const duration = node.arguments?.[0];
  if (duration?.type === "Literal")
    return (
      duration.value === 0 ||
      (typeof duration.value === "string" && ZERO_DURATION.test(duration.value))
    );
  return isMemberOf(duration, names.Duration, (name) => name === "zero");
}

const VI_ADVANCES = new Set([
  "advanceTimersByTime",
  "advanceTimersByTimeAsync",
]);

function isEmptyBlock(node: unknown): boolean {
  const block = node as { readonly type?: string; readonly body?: unknown[] };
  return block?.type === "BlockStatement" && block.body?.length === 0;
}

function isFakeTimerFlush(node: AstNode, names: TestNames): boolean {
  const first = node.arguments?.[0];
  if (isMemberOf(node.callee, names.vi, (name) => VI_ADVANCES.has(name)))
    return first?.type === "Literal" && first.value === 0;
  return (
    isMemberOf(node.callee, names.vi, (name) => name === "waitFor") &&
    (first?.type === "ArrowFunctionExpression" ||
      first?.type === "FunctionExpression") &&
    isEmptyBlock((first as { readonly body?: unknown }).body)
  );
}

function isPoll(callee: AstNode | undefined, names: TestNames): boolean {
  return (
    isMemberOf(callee, names.vi, (name) => VI_POLLS.has(name)) ||
    isMemberOf(callee, names.expect, (name) => name === "poll")
  );
}

export const noRealTimerInEffectTest: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require the TestClock for time and a signal for completion inside an it.effect case: no real timer, no vi.waitFor, vi.waitUntil or expect.poll, and no zero TestClock.adjust, zero fake-timer advance or empty vi.waitFor in a test file.",
    },
    messages: {
      timer:
        "An it.effect case runs on the TestClock: sleep with Effect.sleep and advance with TestClock.adjust, or await a Queue or Deferred the code signals. Real external async belongs in it.live.",
      poll: "An it.effect case waits on a signal: take a Deferred, Queue, Latch or SubscriptionRef that the fake offers, then assert. Real external async belongs in it.live.",
      timerFlush:
        "A zero timer advance or an empty vi.waitFor flushes the scheduler instead of waiting for completion: await the promise or event the operation signals, or advance the fake timers past the deadline the code armed.",
      flush:
        "A zero TestClock.adjust flushes the scheduler instead of waiting for completion: take the Deferred, Queue, Latch or SubscriptionRef the operation signals, or advance the clock past the sleep the fake armed.",
    },
    schema: [],
  },
  create(context) {
    const cases = new Set(TEST_FUNCTIONS);
    const names = testNames();
    return {
      ImportDeclaration(node) {
        collectTestNames(node, cases);
        collectTestHelpers(node, names);
      },
      CallExpression(node) {
        if (isZeroAdjust(node, names))
          return context.report({ node, messageId: "flush" });
        if (isFakeTimerFlush(node, names))
          return context.report({ node, messageId: "timerFlush" });
        if (enclosingCase(node, cases) !== "effect") return;
        if (isRealTimer(node.callee, names))
          context.report({ node, messageId: "timer" });
        else if (isPoll(node.callee, names))
          context.report({ node, messageId: "poll" });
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
        const cast = node as unknown as TsNode;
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
        "Build this fake with stubService<T>(name, { … }) from @zotlit/plugin-kernel/__fixtures__/service-stub.ts, or Layer.mock(Tag, { … }) where a layer takes it: typecheck holds each member to the real shape.",
      never:
        "`as never` hides the fake's type: build it with stubService<T>(name, { … }), Layer.mock(Tag, { … }) or a typed value, so typecheck holds it to the real shape.",
      serviceTyped:
        "Give this fake its real type: `{ … } satisfies Partial<T> as T`, a typed factory of the package, or Layer.mock(Tag, { … }) where a layer takes it. Typecheck then holds each member to the real shape.",
      hostTyped:
        "Type this Obsidian fake: a capability test layer (layerHostApp, Memory…) for Effect code, `{ … } satisfies Partial<T> as T` or a typed factory of the package for an object with members, or a type annotation for plain data.",
      neverTyped:
        "`as never` hides the fake's type: write `{ … } satisfies Partial<T> as T`, a typed factory of the package or a typed value, so typecheck holds each member to the real shape.",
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
        const cast = node as unknown as TsNode;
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
      mock: "Move the module behind the Notifier and observe its notices with testNotifier() from @zotlit/obsidian-kit/__fixtures__/notifier.ts (policies/ui-seams.md).",
    },
    schema: [],
  },
  create(context) {
    const names = testNames();
    return {
      ImportDeclaration(node) {
        collectTestHelpers(node, names);
      },
      CallExpression(node) {
        const source = node.arguments?.[0] as AstNode | undefined;
        if (
          isMemberOf(
            node.callee,
            names.vi,
            (name) => name === "mock" || name === "doMock",
          ) &&
          source?.type === "Literal" &&
          NOTICE_MODULES.has(source.value as string)
        )
          context.report({ node, messageId: "mock" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-effect-tests" },
  rules: {
    "no-effect-run-in-test": noEffectRunInTest,
    "no-notice-mock": noNoticeMock,
    "no-real-timer-in-effect-test": noRealTimerInEffectTest,
    "service-stub": serviceStub,
    "typed-fake": typedFake,
  },
};
