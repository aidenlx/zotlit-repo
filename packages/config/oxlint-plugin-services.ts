import { sep } from "node:path";

import type { AstNode, ModuleProgram, OxcNode, Rule } from "./oxlint-ast.ts";
import {
  constOf,
  definitionOf,
  isAstNode,
  isEffectCode,
  isEffectEntry,
  isMemberOf,
  resolveSource,
} from "./oxlint-ast.ts";

const EFFECT_GENERATOR_CALLEES = new Set(["gen", "fn", "fnUntraced"]);

const DATE = new Set(["Date"]);
const PERFORMANCE = new Set(["performance"]);

function isEffectMember(
  node: AstNode | undefined,
  effect: ReadonlySet<string>,
  names: ReadonlySet<string>,
): boolean {
  return isMemberOf(node, effect, (name) => names.has(name));
}

function isEffectGenerator(
  node: AstNode,
  effect: ReadonlySet<string>,
): boolean {
  if (node.type !== "FunctionExpression" || !node.generator) return false;
  const call = node.parent;
  if (call?.type !== "CallExpression" || !call.arguments?.includes(node))
    return false;
  const { callee } = call;
  return (
    isEffectMember(callee, effect, EFFECT_GENERATOR_CALLEES) ||
    (callee?.type === "CallExpression" &&
      isEffectMember(callee.callee, effect, EFFECT_GENERATOR_CALLEES))
  );
}

function isDisposeKey(node: AstNode | undefined): boolean {
  const key = node?.computed ? node.property : undefined;
  return (
    node?.type === "MemberExpression" &&
    key?.type === "MemberExpression" &&
    key.object?.type === "Identifier" &&
    key.object.name === "Symbol" &&
    (key.property?.name === "dispose" || key.property?.name === "asyncDispose")
  );
}

export const effectNativeResources: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require Scope-managed resources in Effect generators.",
    },
    messages: {
      stack:
        "Acquire with Effect.acquireRelease or Effect.addFinalizer; the generator's Scope owns its resources.",
      using:
        "Acquire with Effect.acquireRelease, or Effect.acquireDisposable for a Disposable; the generator's Scope owns its resources.",
      dispose:
        "Release through the Scope: Effect.acquireRelease, Effect.addFinalizer, or Effect.acquireDisposable.",
    },
    schema: [],
  },
  create(context) {
    const effect = new Set(["Effect"]);
    const functions: boolean[] = [];
    const inEffect = () => functions.at(-1) === true;
    const enter = (node: unknown) =>
      functions.push(isEffectGenerator(node as AstNode, effect));
    const exit = () => functions.pop();
    return {
      ImportDeclaration: collectEffectNames(effect, context.filename),
      FunctionDeclaration: enter,
      "FunctionDeclaration:exit": exit,
      FunctionExpression: enter,
      "FunctionExpression:exit": exit,
      ArrowFunctionExpression: enter,
      "ArrowFunctionExpression:exit": exit,
      VariableDeclaration(node) {
        if (
          inEffect() &&
          (node.kind === "using" || node.kind === "await using")
        )
          context.report({ node, messageId: "using" });
      },
      NewExpression(node) {
        if (
          inEffect() &&
          node.callee.type === "Identifier" &&
          (node.callee.name === "DisposableStack" ||
            node.callee.name === "AsyncDisposableStack")
        )
          context.report({ node, messageId: "stack" });
      },
      CallExpression(node) {
        if (inEffect() && isDisposeKey(node.callee))
          context.report({ node, messageId: "dispose" });
      },
    };
  },
};

export const noLegacyService: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require new services to be Effect services.",
    },
    messages: {
      legacy:
        "Build a new service as a Context.Service tag with a scoped Layer in a feature's serviceGroup.",
    },
    schema: [],
  },
  create(context) {
    const check = ({ superClass }: { superClass?: AstNode | null }) => {
      if (superClass?.type === "Identifier" && superClass.name === "Service")
        context.report({ node: superClass as never, messageId: "legacy" });
    };
    return { ClassDeclaration: check, ClassExpression: check };
  },
};

const TAG_ID = /^zotlit\/[a-z0-9-]+\/[A-Z][A-Za-z0-9]*$/;

export const serviceTagId: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require Context.Service ids of the form zotlit/<module>/<Name>.",
    },
    messages: {
      id: 'Name the tag "zotlit/<module>/<Name>": the module it belongs to, then its class.',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const inner = node.callee;
        if (
          inner.type !== "CallExpression" ||
          inner.callee.type !== "MemberExpression" ||
          inner.callee.object.type !== "Identifier" ||
          inner.callee.object.name !== "Context" ||
          inner.callee.property.type !== "Identifier" ||
          inner.callee.property.name !== "Service"
        )
          return;
        const [id] = node.arguments;
        if (
          id?.type !== "Literal" ||
          typeof id.value !== "string" ||
          !TAG_ID.test(id.value)
        )
          context.report({ node: id ?? node, messageId: "id" });
      },
    };
  },
};

export const cliCommandRegistration: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Register a zotlit:* command through registerCliCommand, not registerCliHandler.",
    },
    messages: {
      handler:
        "Register the command with host.registerCliCommand and an Effect handler (@zotlit/obsidian-kit/cli-command.ts).",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type === "MemberExpression" &&
          !callee.computed &&
          callee.property.type === "Identifier" &&
          callee.property.name === "registerCliHandler" &&
          callee.object.type !== "Super" &&
          callee.object.type !== "ThisExpression"
        )
          context.report({ node: callee.property, messageId: "handler" });
      },
    };
  },
};

interface WorkerNode extends AstNode {
  readonly expression?: WorkerNode;
  readonly typeAnnotation?: WorkerNode;
  readonly typeName?: WorkerNode;
}

function memberName(node: AstNode): unknown {
  return node.computed ? node.property?.value : node.property?.name;
}

function workerType(node: WorkerNode | undefined): boolean {
  if (!node) return false;
  if (node.type === "TSTypeAnnotation") return workerType(node.typeAnnotation);
  return (
    node.type === "TSTypeReference" &&
    ["Worker", "DedicatedWorkerGlobalScope", "WorkerGlobalScope"].includes(
      String(node.typeName?.name),
    )
  );
}

export const workerRpc: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Run workers on effect/rpc." },
    messages: {
      rpc: "Run the worker on effect/rpc; follow packages/zotero-reads/src/{contract/rpc,worker/serve,worker/worker-launch,client/worker-host,worker/in-process}.ts.",
    },
    schema: [],
  },
  create(context) {
    const isConstructor = (node: AstNode) =>
      (node.type === "Identifier" && node.name === "Worker") ||
      (node.type === "MemberExpression" && memberName(node) === "Worker");
    const isWorker = (
      node: WorkerNode | undefined,
      seen = new Set<AstNode>(),
    ): boolean => {
      if (!node || seen.has(node)) return false;
      seen.add(node);
      if (workerType(node.typeAnnotation)) return true;
      if (
        node.type === "TSAsExpression" ||
        node.type === "TSNonNullExpression" ||
        node.type === "ChainExpression"
      )
        return isWorker(node.expression, seen);
      if (node.type === "NewExpression")
        return !!node.callee && isConstructor(node.callee);
      if (node.type === "MemberExpression")
        return (
          String(memberName(node)).toLowerCase().endsWith("worker") ||
          memberName(node) === "self"
        );
      if (node.type !== "Identifier" || typeof node.name !== "string")
        return false;
      for (
        let scope = context.sourceCode.getScope(node as never);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(node.name);
        if (!variable) continue;
        for (const definition of variable.defs) {
          if (workerType((definition.name as WorkerNode).typeAnnotation))
            return true;
          if (
            definition.node.type === "VariableDeclarator" &&
            isWorker(definition.node.init as WorkerNode, seen)
          )
            return true;
        }
        break;
      }
      return node.name === "self" || node.name.toLowerCase().endsWith("worker");
    };
    return {
      NewExpression(node) {
        if (isConstructor(node.callee))
          context.report({ node, messageId: "rpc" });
      },
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type !== "MemberExpression" ||
          !isWorker(callee.object as WorkerNode)
        )
          return;
        const method = memberName(callee);
        if (
          method === "postMessage" ||
          ((method === "addEventListener" ||
            method === "on" ||
            method === "once") &&
            node.arguments[0]?.type === "Literal" &&
            node.arguments[0].value === "message")
        )
          context.report({ node, messageId: "rpc" });
      },
      AssignmentExpression(node) {
        if (
          node.left.type === "MemberExpression" &&
          memberName(node.left) === "onmessage" &&
          isWorker(node.left.object as WorkerNode)
        )
          context.report({ node, messageId: "rpc" });
      },
    };
  },
};

interface EventNode extends AstNode {
  readonly key?: AstNode;
  readonly source?: AstNode | null;
  readonly specifiers?: readonly (AstNode & {
    readonly imported?: AstNode;
    readonly local?: AstNode;
  })[];
}

export const noNanoevents: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require Effect-native events over nanoevents and subclasses of Obsidian's Events.",
    },
    messages: {
      nanoevents:
        "Expose events as Streams and state: a SubscriptionRef for watched state, a PubSub Stream for occurrences (policies/events.md).",
      emitter:
        "Expose events as Streams and state in place of an Obsidian `Events` subclass: a SubscriptionRef for watched state, a PubSub Stream for occurrences (policies/events.md).",
    },
    schema: [],
  },
  create(context) {
    const emitters = new Set<string>();
    const namespaces = new Set<string>();
    const collect = (node: unknown) => {
      const { source, specifiers } = node as EventNode;
      if (typeof source?.value !== "string") return;
      const path = resolveSource(source.value, context.filename);
      if (path !== "obsidian" && !path.includes("/node_modules/obsidian/"))
        return;
      for (const specifier of specifiers ?? []) {
        if (typeof specifier.local?.name !== "string") continue;
        if (specifier.type === "ImportNamespaceSpecifier")
          namespaces.add(specifier.local.name);
        else if (specifier.imported?.name === "Events")
          emitters.add(specifier.local.name);
      }
    };
    const extended = ({ superClass }: { superClass?: AstNode | null }) => {
      if (
        (superClass?.type === "Identifier" &&
          emitters.has(superClass.name as string)) ||
        isMemberOf(
          superClass ?? undefined,
          namespaces,
          (name) => name === "Events",
        )
      )
        context.report({ node: superClass as never, messageId: "emitter" });
    };
    const check = (node: unknown) => {
      const { source } = node as EventNode;
      if (
        source?.type === "Literal" &&
        typeof source.value === "string" &&
        /(?:^|\/)nanoevents$/.test(source.value)
      )
        context.report({ node: source as never, messageId: "nanoevents" });
    };
    return {
      ImportDeclaration(node) {
        check(node);
        collect(node);
      },
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
      ClassDeclaration: extended,
      ClassExpression: extended,
    };
  },
};

const CAPABILITY_TAGS: Readonly<Record<string, string>> = {
  vault: "Vault tag (@zotlit/obsidian-kit/obsidian-vault.ts)",
  metadataCache:
    "MetadataCache tag (@zotlit/obsidian-kit/obsidian-metadata-cache.ts)",
  workspace: "Workspace tag (@zotlit/obsidian-kit/obsidian-workspace.ts)",
  fileManager:
    "FileManager tag (@zotlit/obsidian-kit/obsidian-file-manager.ts)",
};

function isApp(node: AstNode | undefined): boolean {
  if (node?.type === "Identifier") return node.name === "app";
  return (
    node?.type === "MemberExpression" &&
    !node.computed &&
    (node.property?.type === "Identifier" ||
      node.property?.type === "PrivateIdentifier") &&
    node.property.name === "app"
  );
}

function appMember(node: AstNode | undefined): string | undefined {
  return node?.type === "MemberExpression" &&
    !node.computed &&
    isApp(node.object) &&
    typeof node.property?.name === "string"
    ? node.property.name
    : undefined;
}

export const obsidianCapabilities: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require the Obsidian capability tags in a file that imports Effect.",
    },
    messages: {
      capability:
        "Read `app.{{name}}` through the {{tag}}; a file that imports Effect takes Obsidian from the capability tags (policies/events.md → Obsidian events).",
      event:
        "Take `app.{{name}}` events from its capability tag's `changes` Stream (Vault, MetadataCache, Workspace); an event the tag does not expose enters through obsidianEvents from @zotlit/obsidian-kit/effect-obsidian-events.ts (policies/events.md → Obsidian events).",
      registerEvent:
        "Take Obsidian events from a capability tag's `changes` Stream, or, for a source or event with no tag yet, from obsidianEvents in @zotlit/obsidian-kit/effect-obsidian-events.ts: one ordered intake with a failure boundary per event (policies/events.md → Obsidian events).",
    },
    schema: [],
  },
  create(context) {
    let effectNative = false;
    const isAppOn = (node: AstNode | undefined) =>
      node?.type === "MemberExpression" &&
      !node.computed &&
      node.property?.name === "on" &&
      appMember(node.object) !== undefined;
    return {
      Program(program) {
        effectNative = isEffectCode(
          (program as ModuleProgram).body ?? [],
          context,
        );
      },
      MemberExpression(node) {
        if (!effectNative) return;
        const name = appMember(node);
        const tag = name === undefined ? undefined : CAPABILITY_TAGS[name];
        if (!tag || isAppOn(node.parent)) return;
        context.report({
          node: node,
          messageId: "capability",
          data: { name: name!, tag },
        });
      },
      CallExpression(node) {
        if (!effectNative) return;
        const callee = node.callee as AstNode;
        if (
          (callee.type === "Identifier" && callee.name === "registerEvent") ||
          (callee.type === "MemberExpression" &&
            !callee.computed &&
            callee.property?.name === "registerEvent")
        )
          context.report({ node, messageId: "registerEvent" });
        else if (isAppOn(callee))
          context.report({
            node: callee as never,
            messageId: "event",
            data: { name: String(appMember(callee.object)) },
          });
      },
    };
  },
};

const FUNCTION_TYPES = new Set([
  "FunctionExpression",
  "FunctionDeclaration",
  "ArrowFunctionExpression",
]);

export const layerStreamConsumer: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require forkEach for a Stream consumer in a layer body.",
    },
    messages: {
      forkEach:
        "Consume the Stream with `yield* forkEach(stream, handle)` from @zotlit/plugin-kernel/effect-stream.ts so the layer's Scope owns it (policies/events.md).",
    },
    schema: [],
  },
  create(context) {
    const effect = new Set(["Effect"]);
    const inLayerBody = (node: AstNode) => {
      for (let at = node.parent; at; at = at.parent)
        if (FUNCTION_TYPES.has(at.type)) return isEffectGenerator(at, effect);
      return false;
    };
    return {
      ImportDeclaration: collectEffectNames(effect, context.filename),
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "subscribe" &&
          inLayerBody(node)
        )
          context.report({ node, messageId: "forkEach" });
      },
    };
  },
};

function isStreamRunForEach(node: AstNode | undefined): boolean {
  if (node?.type !== "CallExpression") return false;
  const { callee } = node;
  return (
    callee?.type === "MemberExpression" &&
    callee.object?.type === "Identifier" &&
    callee.object.name === "Stream" &&
    callee.property?.type === "Identifier" &&
    callee.property.name === "runForEach"
  );
}

export const noHandSubscribe: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow running Stream.runForEach through runFork to subscribe from plain code.",
    },
    messages: {
      subscribe:
        "Subscribe with `bridge.subscribe(stream, callback)` when you hold the plugin runtime's bridge, or `subscribe(runtime, stream, callback)` from @zotlit/plugin-kernel/effect-stream.ts when you hold a runtime; an Effect consumer in a layer uses `forkEach` (policies/events.md).",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee as AstNode;
        if (calledName(callee) !== "runFork") return;
        const [effect] = node.arguments as readonly AstNode[];
        if (isStreamRunForEach(effect))
          context.report({ node, messageId: "subscribe" });
      },
    };
  },
};

const CAUSE_OR_EXIT = new Set(["Cause", "Exit"]);

export const interruptPredicate: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Require hasInterruptsOnly to tell shutdown from failure.",
    },
    messages: {
      only: "Use `hasInterruptsOnly`: a cause with an interrupt and a failure is a failure.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          isMemberOf(
            node.callee,
            CAUSE_OR_EXIT,
            (name) => name === "hasInterrupts",
          )
        )
          context.report({ node, messageId: "only" });
      },
    };
  },
};

function isStateTag(node: AstNode | undefined): boolean {
  return (
    node?.type === "MemberExpression" &&
    node.property?.name === "_tag" &&
    node.object?.type === "MemberExpression" &&
    node.object.property?.name === "state"
  );
}

export const scopeClosed: Rule = {
  meta: {
    type: "suggestion",
    docs: { description: "Require isScopeClosed to test a closed Scope." },
    messages: {
      helper:
        "Test the Scope with `isScopeClosed(scope)` from @zotlit/plugin-kernel/effect-scope.ts.",
    },
    schema: [],
  },
  create(context) {
    const closed = (side: AstNode | undefined) =>
      side?.type === "Literal" && side.value === "Closed";
    return {
      BinaryExpression(node) {
        const left = node.left as AstNode;
        const right = node.right as AstNode;
        if (
          (isStateTag(left) && closed(right)) ||
          (isStateTag(right) && closed(left))
        )
          context.report({ node, messageId: "helper" });
      },
    };
  },
};

const DEFAULT_RUNTIME_CALLS = new Set([
  "runSync",
  "runPromise",
  "runFork",
  "runPromiseExit",
  "runSyncExit",
  "runCallback",
]);

type ImportDeclarationNode = Extract<OxcNode, { type: "ImportDeclaration" }>;

export const noDefaultRuntime: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Forbid running an Effect with an empty context.",
    },
    messages: {
      empty:
        "run the Effect through the plugin's bridge, a layer's context runner or a runtime; `Effect.{{name}}` runs it with an empty context, so its logs skip the plugin logger",
    },
    schema: [],
  },
  create(context) {
    const effectNames = new Set<string>();
    return {
      ImportDeclaration: collectEffectNames(effectNames, context.filename),
      CallExpression(node) {
        const callee = node.callee as AstNode;
        if (
          isMemberOf(callee, effectNames, (name) =>
            DEFAULT_RUNTIME_CALLS.has(name),
          )
        )
          context.report({
            node: callee as never,
            messageId: "empty",
            data: { name: String(callee.property?.name) },
          });
      },
    };
  },
};

function collectEffectNames(names: Set<string>, importer: string) {
  return (node: ImportDeclarationNode): void => {
    const { source, specifiers } = node;
    if (!isEffectEntry(source.value, importer)) return;
    for (const specifier of specifiers) {
      if (
        specifier.type === "ImportSpecifier" &&
        specifier.imported.type === "Identifier" &&
        specifier.imported.name === "Effect"
      )
        names.add(specifier.local.name);
    }
  };
}

const CAPTURED_RUNNERS = new Set([
  "runPromiseWith",
  "runPromiseExitWith",
  "runForkWith",
  "runCallbackWith",
]);

export const scopedRunner: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a Promise, fork or callback runner over a captured context in a service.",
    },
    messages: {
      captured:
        "build the runner on a Scope (`scopedBridge`, `forkedBridge`, `FiberSet.runtime`, or `effectBridge(runtime)`); `Effect.{{name}}` runs outside every Scope, so unload leaves its runs going",
    },
    schema: [],
  },
  create(context) {
    const effectNames = new Set<string>();
    return {
      ImportDeclaration: collectEffectNames(effectNames, context.filename),
      CallExpression(node) {
        const callee = node.callee as AstNode;
        if (
          isMemberOf(callee, effectNames, (name) => CAPTURED_RUNNERS.has(name))
        )
          context.report({
            node: callee as never,
            messageId: "captured",
            data: { name: String(callee.property?.name) },
          });
      },
    };
  },
};

interface TypeNode extends AstNode {
  readonly typeAnnotation?: TypeNode;
  readonly returnType?: TypeNode;
  readonly typeName?: TypeNode;
  readonly left?: TypeNode;
  readonly right?: TypeNode;
  readonly members?: readonly TypeNode[];
  readonly types?: readonly TypeNode[];
  readonly body?: TypeNode | readonly TypeNode[];
  readonly declaration?: TypeNode | null;
  readonly declarations?: readonly TypeNode[];
  readonly id?: TypeNode;
  readonly init?: TypeNode | null;
  readonly params?: readonly TypeNode[];
  readonly key?: TypeNode;
  readonly extends?: readonly TypeNode[];
  readonly expression?: TypeNode;
}

function isTemporalType(node: TypeNode | undefined, name: string): boolean {
  const type = node?.type === "TSTypeReference" ? node.typeName : undefined;
  return (
    type?.type === "TSQualifiedName" &&
    type.left?.type === "Identifier" &&
    type.left.name === "Temporal" &&
    type.right?.name === name
  );
}

function isClockFunction(node: TypeNode | undefined): boolean {
  if (!node) return false;
  if (node.type === "TSUnionType")
    return (node.types ?? []).some(isClockFunction);
  if (node.type !== "TSFunctionType") return false;
  const returned = node.returnType?.typeAnnotation;
  return (
    returned?.type === "TSNumberKeyword" || isTemporalType(returned, "Instant")
  );
}

function isNowMember(member: TypeNode): boolean {
  const key = member.computed ? undefined : member.key;
  if (key?.type !== "Identifier" || key.name !== "now") return false;
  if (member.type === "TSMethodSignature") {
    const returned = member.returnType?.typeAnnotation;
    return (
      returned?.type === "TSNumberKeyword" ||
      isTemporalType(returned, "Instant")
    );
  }
  return (
    member.type === "TSPropertySignature" &&
    isClockFunction(member.typeAnnotation?.typeAnnotation)
  );
}

const ANNOTATION_SERVICES =
  /\/annotations\/src\/(?:core|obsidian|desktop)\/(?:annotation-repository|attachment-open|excerpt-image|pdf-annotation-editor|reader-session)\//;

const CITATION_SERVICES =
  /\/citations\/src\/(?:core|obsidian|desktop)\/(?:annotation-popover|citation-index|citation-parse|citation-popover|citation-text|citekey-editor|citekey-navigation|citekey-reading|graph-citations|pandoc|wikilink-editor|wikilink-reading)\//;

const NOTES_SERVICES =
  /\/(?:notes\/src\/(?:core|obsidian|desktop)\/(?:note-feature|note-import|profile|profile-selection|template|batch)\/|template-workbench\/src\/(?:(?:core|obsidian|desktop)\/cli\/|desktop\/view\/customize\.ts))/;
const QUERY_SERVICES =
  /\/(?:query-views\/src\/(?:core|obsidian|desktop)\/item-query|library-view\/src\/(?:core|obsidian|desktop)\/release)\//;

export const clockTime: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Read time through Clock in a file that imports Effect.",
    },
    messages: {
      clock:
        "read time through `Clock` (`Clock.currentTimeMillis` or `DateTime.now` in Effect code; `instantClock(yield* Clock.Clock)` from `@zotlit/plugin-kernel/worker/effect-clock.ts` for a non-Effect core), so a TestClock drives it",
      option:
        "do not take a `now` option; read time through `Clock` (`instantClock(yield* Clock.Clock)` from `@zotlit/plugin-kernel/worker/effect-clock.ts`), so a TestClock drives it",
    },
    schema: [],
  },
  create(context) {
    let effectNative = false;
    let declarations: readonly TypeNode[] = [];
    const filename = context.filename.replaceAll(sep, "/");
    const inServices =
      filename.includes("/src/services/") ||
      filename.includes("/plugin-services/src/") ||
      ANNOTATION_SERVICES.test(filename) ||
      CITATION_SERVICES.test(filename) ||
      NOTES_SERVICES.test(filename) ||
      QUERY_SERVICES.test(filename);

    const membersOf = (
      type: TypeNode | undefined,
      seen = new Set<TypeNode>(),
    ): readonly TypeNode[] => {
      if (!type || seen.has(type)) return [];
      seen.add(type);
      switch (type.type) {
        case "TSTypeLiteral":
          return type.members ?? [];
        case "TSIntersectionType":
        case "TSUnionType":
          return (type.types ?? []).flatMap((part) => membersOf(part, seen));
        case "TSInterfaceDeclaration": {
          const body = type.body as TypeNode | undefined;
          return body?.type === "TSInterfaceBody"
            ? ((body.body as readonly TypeNode[] | undefined) ?? [])
            : [];
        }
        case "TSTypeAliasDeclaration":
          return membersOf(type.typeAnnotation, seen);
        case "TSTypeReference": {
          const name = type.typeName;
          if (name?.type !== "Identifier") return [];
          return declarations
            .filter((declaration) => declaration.id?.name === name.name)
            .flatMap((declaration) => membersOf(declaration, seen));
        }
        default:
          return [];
      }
    };

    const hasNowOption = (param: TypeNode): boolean => {
      const target = param.type === "AssignmentPattern" ? param.left : param;
      if (
        target?.type === "Identifier" &&
        target.name === "now" &&
        isClockFunction(target.typeAnnotation?.typeAnnotation)
      )
        return true;
      return membersOf(target?.typeAnnotation?.typeAnnotation).some(
        isNowMember,
      );
    };

    const checkLayer = (name: unknown, fn: TypeNode | null | undefined) => {
      if (
        !inServices ||
        typeof name !== "string" ||
        !name.startsWith("layer") ||
        (fn?.type !== "FunctionDeclaration" &&
          fn?.type !== "FunctionExpression" &&
          fn?.type !== "ArrowFunctionExpression")
      )
        return;
      for (const param of fn.params ?? [])
        if (hasNowOption(param))
          context.report({ node: param as never, messageId: "option" });
    };

    return {
      Program(program) {
        const body = (program as ModuleProgram).body ?? [];
        effectNative = isEffectCode(body, context);
        declarations = body.flatMap((statement) => {
          const node = statement as TypeNode;
          const declaration =
            node.type === "ExportNamedDeclaration" ? node.declaration : node;
          return declaration?.type === "TSInterfaceDeclaration" ||
            declaration?.type === "TSTypeAliasDeclaration"
            ? [declaration]
            : [];
        });
      },
      ExportNamedDeclaration(node) {
        const declaration = (node as TypeNode).declaration;
        if (declaration?.type === "FunctionDeclaration")
          checkLayer(declaration.id?.name, declaration);
        if (declaration?.type === "VariableDeclaration")
          for (const declarator of declaration.declarations ?? [])
            checkLayer(declarator.id?.name, declarator.init);
      },
      CallExpression(node) {
        if (!effectNative) return;
        const callee = node.callee as TypeNode;
        const system =
          isMemberOf(callee, DATE, (name) => name === "now") ||
          isMemberOf(callee, PERFORMANCE, (name) => name === "now");
        if (system) context.report({ node, messageId: "clock" });
      },
      NewExpression(node) {
        const callee = node.callee as TypeNode;
        if (
          effectNative &&
          callee.type === "Identifier" &&
          callee.name === "Date" &&
          node.arguments.length === 0
        )
          context.report({ node, messageId: "clock" });
      },
    };
  },
};

function isTemporalRoot(node: TypeNode): boolean {
  const parent: TypeNode | null | undefined = node.parent;
  return (
    (parent?.type === "MemberExpression" && parent.object === node) ||
    (parent?.type === "TSQualifiedName" && parent.left === node)
  );
}

export const temporalInEffect: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Use Effect's DateTime, not Temporal, in a file that imports Effect.",
    },
    messages: {
      temporal:
        "use Effect's `DateTime` in Effect code (`DateTime.Utc` for an instant, `DateTime.Zoned` where the zone matters, `DateTime.now` or `Clock` for the current time) and `Duration` for a span; plain code that keeps `Temporal` converts at the edge with `@zotlit/plugin-kernel/worker/effect-clock.ts`",
    },
    schema: [],
  },
  create(context) {
    let effectNative = false;
    return {
      Program(program) {
        effectNative = isEffectCode(
          (program as ModuleProgram).body ?? [],
          context,
        );
      },
      Identifier(node) {
        const identifier: unknown = node;
        if (
          effectNative &&
          node.name === "Temporal" &&
          isAstNode(identifier) &&
          isTemporalRoot(identifier)
        )
          context.report({ node, messageId: "temporal" });
      },
    };
  },
};

const REAL_TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const TEST_CASES = new Set(["it", "test"]);
const OWNED_CASES = new Set(["effect", "live", "layer", "prop"]);

function calledName(callee: AstNode | undefined): unknown {
  if (callee?.type === "Identifier") return callee.name;
  return callee?.type === "MemberExpression" && !callee.computed
    ? callee.property?.name
    : undefined;
}

function isOwnedCase(callee: AstNode | undefined): boolean {
  let owned = false;
  for (let node = callee; node;) {
    if (node.type === "Identifier")
      return owned && TEST_CASES.has(node.name as string);
    if (node.type === "MemberExpression") {
      if (OWNED_CASES.has(node.property?.name as string)) owned = true;
      node = node.object;
    } else if (node.type === "CallExpression") node = node.callee;
    else return false;
  }
  return false;
}

function functionName(node: AstNode): string | undefined {
  for (let at = node.parent; at; at = at.parent) {
    if (at.type === "FunctionDeclaration")
      return (at as AstNode & { id?: AstNode }).id?.name as string | undefined;
    if (
      at.type === "ArrowFunctionExpression" ||
      at.type === "FunctionExpression"
    ) {
      const holder = at.parent as AstNode & { id?: AstNode };
      if (
        holder?.type === "VariableDeclarator" &&
        holder.id?.type === "Identifier"
      )
        return holder.id.name as string;
    }
  }
  return undefined;
}

export const timerInEffect: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Wait through Effect's Clock, not a real timer, in Effect code.",
    },
    messages: {
      timer:
        "wait with `Effect.sleep`, repeat with a `Schedule`, or read `Clock` in Effect code, so a TestClock drives it; to wait for another task, await a `Deferred` that the task completes. `{{name}}` runs on real time",
    },
    schema: [],
  },
  create(context) {
    let effectNative = false;
    const effectNames = new Set<string>();
    const collect = collectEffectNames(effectNames, context.filename);
    const helperTimers = new Map<string, { node: AstNode; name: string }[]>();
    const helperUses = new Map<string, Set<string>>();
    const usedInEffect = new Set<string>();
    const scope = (node: AstNode) => {
      let promised = false;
      let inEffect = false;
      for (let child = node, parent = node.parent; parent;) {
        if (
          !inEffect &&
          parent.type === "NewExpression" &&
          parent.callee?.type === "Identifier" &&
          parent.callee.name === "Promise"
        )
          promised = true;
        if (
          parent.type === "CallExpression" &&
          parent.arguments?.includes(child)
        ) {
          if (isOwnedCase(parent.callee))
            return { promised, owned: true, outside: false };
          const callee =
            parent.callee?.type === "CallExpression"
              ? parent.callee.callee
              : parent.callee;
          if (isMemberOf(callee, effectNames, () => true)) inEffect = true;
        }
        child = parent;
        parent = parent.parent;
      }
      return { promised, owned: false, outside: !inEffect };
    };
    return {
      Program(program) {
        effectNative = isEffectCode(
          (program as ModuleProgram).body ?? [],
          context,
        );
      },
      ImportDeclaration(node) {
        collect(node);
        const { source, specifiers } = node;
        if (source.value !== "effect/Effect") return;
        for (const specifier of specifiers)
          if (specifier.type === "ImportNamespaceSpecifier")
            effectNames.add(specifier.local.name);
      },
      Identifier(node) {
        if (!effectNative) return;
        const parent = node.parent;
        if (
          (parent?.type === "MemberExpression" &&
            parent.property === node &&
            !parent.computed) ||
          parent?.type === "VariableDeclarator" ||
          parent?.type === "FunctionDeclaration"
        )
          return;
        const { name } = node;
        const found = scope(node);
        if (found.owned) return;
        if (!found.outside) usedInEffect.add(name);
        const holder = functionName(node);
        if (holder && holder !== name)
          helperUses.set(
            holder,
            (helperUses.get(holder) ?? new Set()).add(name),
          );
      },
      CallExpression(node) {
        if (!effectNative) return;
        const name = calledName(node.callee);
        if (typeof name !== "string") return;
        const timer = REAL_TIMERS.has(name);
        if (!timer && name !== "queueMicrotask") return;
        const found = scope(node);
        if (found.owned || !(timer || found.promised)) return;
        if (!found.outside)
          return context.report({ node, messageId: "timer", data: { name } });
        const holder = functionName(node);
        if (holder)
          helperTimers.set(holder, [
            ...(helperTimers.get(holder) ?? []),
            { node, name },
          ]);
      },
      "Program:exit"() {
        const reached = new Set<string>();
        const visit = (name: string) => {
          if (reached.has(name)) return;
          reached.add(name);
          for (const next of helperUses.get(name) ?? []) visit(next);
        };
        for (const name of usedInEffect) visit(name);
        for (const [holder, timers] of helperTimers)
          if (reached.has(holder))
            for (const { node, name } of timers)
              context.report({
                node: node as never,
                messageId: "timer",
                data: { name },
              });
      },
    };
  },
};

export const noPlainServiceAdapters: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a `<service>/plain` adapter; read the service's Effect tag.",
    },
    messages: {
      adapter:
        "Read the Effect service tag, and from outside Effect run its calls through the runtime's `bridge` (policies/services.md → Bridge).",
    },
    schema: [],
  },
  create(context) {
    const check = (node: unknown) => {
      const source = node as { readonly source?: { readonly value?: unknown } };
      const value = source.source?.value;
      if (typeof value !== "string") return;
      const path = resolveSource(value, context.filename);
      if (
        (path.startsWith("#services/") ||
          path.startsWith("@zotlit/plugin-services/") ||
          path.startsWith("@zotlit/annotations/") ||
          path.startsWith("@zotlit/citations/") ||
          path.startsWith("@zotlit/notes/") ||
          path.startsWith("@zotlit/template-workbench/") ||
          path.startsWith("@zotlit/query-views/") ||
          path.startsWith("@zotlit/library-view/") ||
          path.includes("/src/services/") ||
          path.includes("/plugin-services/src/") ||
          path.includes("/annotations/src/") ||
          path.includes("/citations/src/") ||
          path.includes("/notes/src/") ||
          path.includes("/template-workbench/src/") ||
          path.includes("/query-views/src/") ||
          path.includes("/library-view/src/")) &&
        ["plain", "plain.ts", "plain.js"].includes(path.split("/").at(-1)!)
      )
        context.report({ node: node as never, messageId: "adapter" });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};

const FIBER_WAITS = new Set(["join", "await"]);
const EFFECT_SEQUENCE = new Set(["flatMap", "andThen"]);
const EFFECT_SYNC = new Set(["sync"]);

function unwrapped(node: AstNode | null | undefined): AstNode | undefined {
  let value = node ?? undefined;
  while (
    value?.type === "TSAsExpression" ||
    value?.type === "TSSatisfiesExpression" ||
    value?.type === "TSNonNullExpression" ||
    value?.type === "ParenthesizedExpression"
  )
    value = (value as AstNode & { readonly expression?: AstNode }).expression;
  return value;
}

function sequencedFrom(
  fn: AstNode,
  effect: ReadonlySet<string>,
): AstNode | undefined {
  const call = fn.parent;
  if (
    call?.type !== "CallExpression" ||
    !isEffectMember(call.callee, effect, EFFECT_SEQUENCE)
  )
    return undefined;
  const args = call.arguments ?? [];
  if (args.length === 2 && args[1] === fn) return args[0];
  const pipe = call.parent;
  return args.length === 1 &&
    pipe?.type === "CallExpression" &&
    pipe.callee?.type === "MemberExpression" &&
    pipe.callee.property?.name === "pipe" &&
    pipe.arguments?.[0] === call
    ? pipe.callee.object
    : undefined;
}

function isEffectSync(
  node: AstNode | undefined,
  effect: ReadonlySet<string>,
): boolean {
  const call = unwrapped(node);
  return (
    call?.type === "CallExpression" &&
    isEffectMember(call.callee, effect, EFFECT_SYNC)
  );
}

const EFFECT_LAYER = "@zotlit/plugin-kernel/effect-layer.ts";

function isEffectLayer(path: string): boolean {
  return (
    path === EFFECT_LAYER || path.endsWith("/plugin-kernel/src/effect-layer.ts")
  );
}

export const buildRuntimeInTests: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep buildRuntime to tests and test support; other code takes its runtime from startRuntime.",
    },
    messages: {
      build:
        "Take the runtime from startRuntime (@zotlit/plugin-kernel/effect-layer.ts), which resolves after the graph is acquired: a synchronous read from a runtime of buildRuntime throws AsyncFiberError until runtime.context() resolves. buildRuntime is for tests and test support.",
    },
    schema: [],
  },
  create(context) {
    const namespaces = new Set<string>();
    const check = (node: unknown) => {
      const { source, specifiers } = node as {
        readonly source?: { readonly value?: unknown } | null;
        readonly specifiers?: readonly OxcNode[];
      };
      if (typeof source?.value !== "string") return;
      if (!isEffectLayer(resolveSource(source.value, context.filename))) return;
      for (const specifier of specifiers ?? []) {
        const named = specifier as {
          readonly type: string;
          readonly imported?: { readonly name?: unknown };
          readonly local?: { readonly name?: unknown };
        };
        if (named.type === "ImportNamespaceSpecifier") {
          if (typeof named.local?.name === "string")
            namespaces.add(named.local.name);
          continue;
        }
        const name =
          named.type === "ImportSpecifier"
            ? named.imported?.name
            : named.local?.name;
        if (name === "buildRuntime")
          context.report({ node: specifier, messageId: "build" });
      }
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          namespaces.has(node.object.name) &&
          !node.computed &&
          node.property.type === "Identifier" &&
          node.property.name === "buildRuntime"
        )
          context.report({ node, messageId: "build" });
      },
    };
  },
};

export const joinForked: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid Fiber.join and Fiber.await on a fiber that a synchronous call started, such as a host runner.",
    },
    messages: {
      wait: "Wait for this fiber with joinForked from @zotlit/plugin-kernel/fiber-exit.ts (joinOnView or latestSlot for a view runner), in Effect.exit for an Exit: Fiber.{{wait}} leaves the fiber running when its caller is interrupted, also before the wait starts.",
    },
    schema: [],
  },
  create(context) {
    const effect = new Set(["Effect"]);
    const fiber = new Set(["Fiber"]);
    const startedByCall = (
      node: AstNode | null | undefined,
      seen = new Set<AstNode>(),
    ): boolean => {
      const value = unwrapped(node);
      if (!value || seen.has(value)) return false;
      seen.add(value);
      if (value.type === "CallExpression") return true;
      if (value.type === "YieldExpression")
        return isEffectSync(
          (value as AstNode & { readonly argument?: AstNode }).argument,
          effect,
        );
      if (value.type !== "Identifier") return false;
      const definition = definitionOf(context, value);
      if (definition?.type === "Parameter")
        return isEffectSync(sequencedFrom(definition.node, effect), effect);
      const alias = constOf(definition);
      return alias ? startedByCall(alias.init, seen) : false;
    };
    return {
      ImportDeclaration(node) {
        collectEffectNames(effect, context.filename)(node);
        if (!isEffectEntry(node.source.value, context.filename)) return;
        for (const specifier of node.specifiers)
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "Fiber"
          )
            fiber.add(specifier.local.name);
      },
      CallExpression(node) {
        const { callee } = node;
        if (!isEffectMember(callee, fiber, FIBER_WAITS)) return;
        if (!startedByCall(node.arguments[0])) return;
        context.report({
          node,
          messageId: "wait",
          data: {
            wait:
              callee.type === "MemberExpression" &&
              callee.property.type === "Identifier"
                ? callee.property.name
                : "join",
          },
        });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-services" },
  rules: {
    "build-runtime-in-tests": buildRuntimeInTests,
    "cli-command-registration": cliCommandRegistration,
    "clock-time": clockTime,
    "effect-native-resources": effectNativeResources,
    "interrupt-predicate": interruptPredicate,
    "join-forked": joinForked,
    "layer-stream-consumer": layerStreamConsumer,
    "no-default-runtime": noDefaultRuntime,
    "no-hand-subscribe": noHandSubscribe,
    "no-legacy-service": noLegacyService,
    "no-nanoevents": noNanoevents,
    "no-plain-service-adapters": noPlainServiceAdapters,
    "obsidian-capabilities": obsidianCapabilities,
    "scope-closed": scopeClosed,
    "scoped-runner": scopedRunner,
    "service-tag-id": serviceTagId,
    "temporal-in-effect": temporalInEffect,
    "timer-in-effect": timerInEffect,
    "worker-rpc": workerRpc,
  },
};
