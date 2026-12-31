import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import {
  atomRegistryMake,
  buildRuntimeInTests,
  cliCommandRegistration,
  clockTime,
  effectNativeResources,
  familyKey,
  interruptPredicate,
  joinForked,
  layerName,
  layerStreamConsumer,
  noDefaultRuntime,
  noHandSubscribe,
  noLegacyService,
  noNanoevents,
  noPlainServiceAdapters,
  noSignalInEffectApi,
  obsidianCapabilities,
  scopeClosed,
  scopedRunner,
  serviceMethodSpan,
  serviceTagId,
  syncAsyncDispose,
  temporalInEffect,
  timerInEffect,
  workerRpc,
} from "./oxlint-plugin-services.ts";

RuleTester.describe = (name, fn) => {
  describe(name, fn);
};
RuleTester.it = (name, fn) => {
  it(name, fn);
};

const packages = join(import.meta.dirname, "__fixtures__/workspace/packages");
const tester = new RuleTester({
  cwd: join(packages, "plugin-kernel/src"),
  languageOptions: { parserOptions: { lang: "ts" } },
});

tester.run("effect-native-resources", effectNativeResources, {
  valid: [
    `Effect.gen(function* () {
      yield* Effect.acquireRelease(acquire, (d) => Effect.sync(() => d[Symbol.dispose]()));
    })`,
    `async function load() {
      await using stack = new AsyncDisposableStack();
      stack.defer(close);
    }`,
    `function* items() { using lock = take(); yield lock; }`,
    `Effect.fnUntraced(function* () { yield* Effect.acquireDisposable(Effect.sync(() => registerEvent(ref))); })`,
  ],
  invalid: [
    {
      code: "Effect.gen(function* () { using sub = registerEvent(ref); })",
      errors: [{ messageId: "using" }],
    },
    {
      code: 'import { Effect as E } from "effect";\nE.gen(function* () { using sub = registerEvent(ref); })',
      errors: [{ messageId: "using" }],
    },
    {
      code: "Effect.fnUntraced(function* () { const stack = new AsyncDisposableStack(); })",
      errors: [{ messageId: "stack" }],
    },
    {
      code: 'Effect.fn("load")(function* () { sub[Symbol.dispose](); })',
      errors: [{ messageId: "dispose" }],
    },
    {
      code: "Effect.gen(function* () { yield* Effect.promise(() => 0); service[Symbol.asyncDispose](); })",
      errors: [{ messageId: "dispose" }],
    },
  ],
});

tester.run("no-legacy-service", noLegacyService, {
  valid: [
    'class UseLedger extends Context.Service<UseLedger, Shape>()("zotlit/use-ledger/UseLedger") {}',
    "class Panel extends ItemView {}",
  ],
  invalid: [
    {
      code: "class Thing extends Service {}",
      errors: [{ messageId: "legacy" }],
    },
    {
      code: "const Thing = class extends Service<State> {};",
      errors: [{ messageId: "legacy" }],
    },
  ],
});

tester.run("service-tag-id", serviceTagId, {
  valid: [
    'class Connection extends Context.Service<Connection, Shape>()("zotlit/zotero-reads/Connection") {}',
    'class ObsidianApp extends Context.Service<ObsidianApp, App>()("zotlit/obsidian/ObsidianApp") {}',
  ],
  invalid: [
    {
      code: 'class Probe extends Context.Service<Probe, Shape>()("test/Probe") {}',
      errors: [{ messageId: "id" }],
    },
    {
      code: 'class Probe extends Context.Service<Probe, Shape>()("zotlit/UseLedger") {}',
      errors: [{ messageId: "id" }],
    },
  ],
});

tester.run("cli-command-registration", cliCommandRegistration, {
  valid: [
    `host.registerCliCommand("zotlit:a", "A", null, handler)`,
    `class P { registerCliHandler() { super.registerCliHandler(a, b, c, d); } }`,
    `class P { run() { this.registerCliHandler(a, b, c, d); } }`,
  ],
  invalid: [
    {
      code: `plugin.registerCliHandler("zotlit:a", "A", null, handler)`,
      errors: [{ messageId: "handler" }],
    },
  ],
});

tester.run("worker-rpc", workerRpc, {
  valid: [
    'window.postMessage(data, "*")',
    "port.postMessage(data)",
    'port.addEventListener("message", receive)',
    "port.onmessage = receive",
    'worker.addEventListener("error", fail)',
    'worker.removeEventListener("message", receive)',
    "const task = new MessageChannel(); task.port2.postMessage(null)",
  ],
  invalid: [
    { code: "new Worker(url)", errors: [{ messageId: "rpc" }] },
    { code: "new globalThis.Worker(url)", errors: [{ messageId: "rpc" }] },
    { code: "worker.postMessage(data)", errors: [{ messageId: "rpc" }] },
    { code: "self.postMessage(data)", errors: [{ messageId: "rpc" }] },
    { code: "this.worker.postMessage(data)", errors: [{ messageId: "rpc" }] },
    { code: 'worker?.["postMessage"](data)', errors: [{ messageId: "rpc" }] },
    {
      code: "function send(endpoint: Worker) { endpoint.postMessage(data) }",
      errors: [{ messageId: "rpc" }],
    },
    {
      code: "const task: Worker = getTask(); const endpoint = task; endpoint.postMessage(data)",
      errors: [{ messageId: "rpc" }],
    },
    {
      code: "const endpoint = new Worker(url); endpoint.postMessage(data)",
      errors: [{ messageId: "rpc" }, { messageId: "rpc" }],
    },
    {
      code: 'worker.addEventListener("message", receive)',
      errors: [{ messageId: "rpc" }],
    },
    {
      code: 'self["addEventListener"]("message", receive)',
      errors: [{ messageId: "rpc" }],
    },
    { code: "self.onmessage = receive", errors: [{ messageId: "rpc" }] },
    { code: 'worker["onmessage"] = receive', errors: [{ messageId: "rpc" }] },
  ],
});

tester.run("no-nanoevents", noNanoevents, {
  valid: [
    'import { PubSub, SubscriptionRef } from "effect";',
    'import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";',
    'import { Component } from "obsidian";\nclass Panel extends Component {}',
    'import { Events } from "./events.ts";\nclass Feed extends Events {}',
    "class Feed extends Events {}",
  ],
  invalid: [
    {
      code: 'import { createNanoEvents } from "@zotlit/shared/nanoevents";',
      errors: [{ messageId: "nanoevents" }],
    },
    {
      code: 'import { createNanoEvents } from "nanoevents";',
      errors: [{ messageId: "nanoevents" }],
    },
    {
      code: 'export { createNanoEvents } from "@zotlit/shared/nanoevents";',
      errors: [{ messageId: "nanoevents" }],
    },
    {
      code: 'const events = await import("nanoevents");',
      errors: [{ messageId: "nanoevents" }],
    },
    {
      code: 'import { Events } from "obsidian";\nclass Feed extends Events {}',
      errors: [{ messageId: "emitter" }],
    },
    {
      code: 'import { Events as Emitter } from "obsidian";\nconst Feed = class extends Emitter {};',
      errors: [{ messageId: "emitter" }],
    },
    {
      code: 'import * as obsidian from "obsidian";\nclass Feed extends obsidian.Events {}',
      errors: [{ messageId: "emitter" }],
    },
  ],
});

tester.run("layer-stream-consumer", layerStreamConsumer, {
  valid: [
    `Effect.gen(function* () { yield* forkEach(settings.changes, apply); })`,
    `function attach(runtime) { return subscribe(runtime, changes, apply); }`,
    `Effect.gen(function* () {
      return { observe: (cb) => subscribe(runner, changes, cb) };
    })`,
  ],
  invalid: [
    {
      code: `Effect.gen(function* () { subscribe(runner, settings.changes, apply); })`,
      errors: [{ messageId: "forkEach" }],
    },
    {
      code: `Effect.fn("layer")(function* () {
        const off = subscribe(runner, changes, apply);
      })`,
      errors: [{ messageId: "forkEach" }],
    },
  ],
});

tester.run("interrupt-predicate", interruptPredicate, {
  valid: [
    "const quiet = Cause.hasInterruptsOnly(cause);",
    "if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return;",
  ],
  invalid: [
    {
      code: "Effect.catchCause((cause) => Cause.hasInterrupts(cause) ? Effect.interrupt : log(cause));",
      errors: [{ messageId: "only" }],
    },
    {
      code: "if (Exit.hasInterrupts(exit)) return;",
      errors: [{ messageId: "only" }],
    },
  ],
});

tester.run("scope-closed", scopeClosed, {
  valid: [
    "if (isScopeClosed(runtime.scope)) return;",
    'if (status._tag === "Closed") return;',
  ],
  invalid: [
    {
      code: 'const closed = () => runtime.scope.state._tag === "Closed";',
      errors: [{ messageId: "helper" }],
    },
    {
      code: 'if ("Closed" === scope.state._tag) return;',
      errors: [{ messageId: "helper" }],
    },
  ],
});

const effect = 'import { Effect } from "effect";\n';

tester.run("obsidian-capabilities", obsidianCapabilities, {
  valid: [
    "const file = app.vault.getFileByPath(path);",
    'stack.use(this.registerEvent(this.app.workspace.on("file-open", open)));',
    'import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";\nconst cache = app.metadataCache.getFileCache(file);',
    'import { Effect } from "effect";\nimport { logServices, withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";\nconst file = app.vault.getFileByPath(path);\nEffect.runSyncWith(logServices)(Effect.logDebug("Read {path}").pipe(Effect.annotateLogs({ path }), withLogCategory("views")));',
    `${effect}Effect.gen(function* () {
      const vault = yield* Vault;
      const file = yield* vault.getFileByPath(path);
    })`,
    `${effect}settings.vault.getName(); emitter.on("change", run);`,
    `${effect}app["vault"];`,
    'import { Effect } from "effect";\nconst file = app.vault.getFileByPath(path);\nEffect.logDebug("Effect.gen reads {path}");',
    'import { Effect as E } from "effect";\nconst file = app.vault.getFileByPath(path);\nE.logDebug("Read {path}");',
  ],
  invalid: [
    {
      code: 'import { subscribe } from "./effect-stream.ts";\nconst file = app.vault.getFileByPath(path);',
      filename: join(packages, "plugin-kernel/src/probe.ts"),
      errors: [{ messageId: "capability" }],
    },
    {
      code: `${effect}const file = app.vault.getFileByPath(path);`,
      errors: [{ messageId: "capability" }],
    },
    {
      code: `${effect}const file = this.app.workspace.getActiveFile();`,
      errors: [{ messageId: "capability" }],
    },
    {
      code: `${effect}const renamed = app.fileManager.renameFile(file, to);`,
      errors: [{ messageId: "capability" }],
    },
    {
      code: 'import { Context } from "effect";\nclass X { #app; read(file) { return this.#app.metadataCache.getFileCache(file); } }',
      errors: [{ messageId: "capability" }],
    },
    {
      code: 'import * as Stream from "effect/Stream";\nconst { adapter } = plugin.app.vault;',
      errors: [{ messageId: "capability" }],
    },
    {
      filename: join(packages, "obsidian-kit/src/probe.ts"),
      code: 'import type { ClosableModal } from "@zotlit/obsidian-kit/effect-modal.ts";\nctx.app.vault.create(path, data);',
      errors: [{ messageId: "capability" }],
    },
    {
      code: 'import { bridgeOf } from "@zotlit/plugin-kernel/effect-bridge.ts";\napp.metadataCache.getFirstLinkpathDest(link, path);',
      errors: [{ messageId: "capability" }],
    },
    {
      code: `${effect}const ref = app.workspace.on("layout-change", update);`,
      errors: [{ messageId: "event" }],
    },
    {
      code: `${effect}this.app.metadataCache.on("changed", update);`,
      errors: [{ messageId: "event" }],
    },
    {
      code: `${effect}this.registerEvent(this.app.vault.on("rename", move));`,
      errors: [{ messageId: "registerEvent" }, { messageId: "event" }],
    },
    {
      code: `${effect}Effect.gen(function* () { registerEvent(vault.on("rename", move)); })`,
      errors: [{ messageId: "registerEvent" }],
    },
  ],
});

tester.run("no-default-runtime", noDefaultRuntime, {
  valid: [
    'import { Effect } from "effect";\nruntime.runSync(x);',
    'import { Effect } from "effect";\nbridge.runPromise(x);',
    'import { Effect } from "effect";\nEffect.runSyncWith(ctx)(x);',
    'import { Effect } from "effect";\nEffect.runPromiseWith(ctx)(x);',
    "const Effect = { runSync: () => 0 };\nEffect.runSync(x);",
    'import { Effect } from "./not-effect";\nEffect.runSync(x);',
    'import { Effect } from "effect";\nStream.runSync(x);',
  ],
  invalid: [
    {
      code: 'import { Effect } from "effect";\nEffect.runSync(x);',
      errors: [{ messageId: "empty" }],
    },
    {
      code: 'import { Effect } from "effect";\nEffect.runPromise(x);',
      errors: [{ messageId: "empty" }],
    },
    {
      code: 'import { Effect } from "effect";\nvoid Effect.runFork(x);',
      errors: [{ messageId: "empty" }],
    },
    {
      code: 'import { Effect as E } from "effect";\nawait E.runPromiseExit(x);',
      errors: [{ messageId: "empty" }],
    },
  ],
});

tester.run("scoped-runner", scopedRunner, {
  valid: [
    'import { Effect } from "effect";\nimport { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";\nEffect.gen(function* () { const bridge = yield* scopedBridge; bridge.runPromise(x); });',
    'import { Effect, FiberSet } from "effect";\nEffect.gen(function* () { const run = yield* FiberSet.makeRuntimePromise(); });',
    'import { Effect } from "effect";\nEffect.runSyncWith(ctx)(x);',
    'import { Effect } from "effect";\nEffect.runSyncExitWith(ctx)(x);',
    "const Effect = { runPromiseWith: () => 0 };\nEffect.runPromiseWith(ctx);",
    'import { Effect } from "./not-effect";\nEffect.runPromiseWith(ctx);',
  ],
  invalid: [
    {
      code: 'import { Effect } from "effect";\nconst run = Effect.runPromiseWith(ctx);',
      errors: [{ messageId: "captured" }],
    },
    {
      code: 'import { Effect } from "effect";\nconst run = Effect.runPromiseExitWith(ctx);',
      errors: [{ messageId: "captured" }],
    },
    {
      code: 'import { Effect as E } from "effect";\nawait E.runPromiseWith(ctx)(x);',
      errors: [{ messageId: "captured" }],
    },
    {
      code: 'import { Effect } from "effect";\nconst run = Effect.runForkWith(ctx);',
      errors: [{ messageId: "captured" }],
    },
    {
      code: 'import { Effect } from "effect";\nconst run = Effect.runCallbackWith(ctx);',
      errors: [{ messageId: "captured" }],
    },
  ],
});

const services = "/repo/apps/obsidian/src/services/example/layer.ts";
const library = join(packages, "plugin-kernel/src/example.ts");
const effectImport = 'import { Effect } from "effect";\n';
const instantOption = { messageId: "option" };

tester.run("clock-time", clockTime, {
  valid: [
    { code: "const at = Date.now();", filename: library },
    { code: "const at = Temporal.Now.instant();", filename: library },
    { code: "const at = performance.now();", filename: library },
    {
      code: "const at = new Date();",
      filename: library,
    },
    {
      code: 'import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";\nconst at = Date.now();\nconst instant = Temporal.Now.instant();',
      filename: library,
    },
    {
      code: `${effectImport}const read = Effect.gen(function* () {\n  const at = yield* Clock.currentTimeMillis;\n  return new Date(at);\n});`,
      filename: library,
    },
    { code: `${effectImport}const at = clock.now();`, filename: library },
    {
      code: `${effectImport}export const layer = (options: { readonly root: string }) => Layer.empty;`,
      filename: services,
    },
    {
      code: `${effectImport}export const layerFor = (options: { readonly now: string }) => Layer.empty;`,
      filename: services,
    },
    {
      code: `${effectImport}export function build(options: { now?: () => Temporal.Instant }) {}`,
      filename: services,
    },
    {
      code: `${effectImport}export const layer = (options: { now?: () => number }) => Layer.empty;`,
      filename: library,
    },
  ],
  invalid: [
    {
      code: `${effectImport}const at = Date.now();`,
      filename: library,
      errors: [{ messageId: "clock" }],
    },
    {
      code: 'import { Clock } from "effect";\nconst at = performance.now();',
      filename: library,
      errors: [{ messageId: "clock" }],
    },
    {
      code: `${effectImport}const at = new Date();`,
      filename: library,
      errors: [{ messageId: "clock" }],
    },
    {
      code: `${effectImport}export const layer = (options: { readonly now?: () => Temporal.Instant } = {}) => Layer.empty;`,
      filename: services,
      errors: [instantOption],
    },
    {
      code: `${effectImport}export function layerLive(options: { now: () => number }) { return Layer.empty; }`,
      filename: services,
      errors: [instantOption],
    },
    {
      code: `${effectImport}interface LayerOptions { readonly now?: () => Temporal.Instant }\nexport const layer = (options: LayerOptions = {}) => Layer.empty;`,
      filename: services,
      errors: [instantOption],
    },
    {
      code: `${effectImport}export type LayerOptions = Base & { now(): number };\nexport const layer = ({ now }: LayerOptions) => Layer.empty;`,
      filename: services,
      errors: [instantOption],
    },
    {
      code: `${effectImport}export const layerSessions = (now: () => Temporal.Instant = () => Temporal.Instant.from(zero)) => Layer.empty;`,
      filename: services,
      errors: [instantOption],
    },
  ],
});

const temporal = { messageId: "temporal" };

tester.run("temporal-in-effect", temporalInEffect, {
  valid: [
    { code: "const at = Temporal.Instant.from(text);", filename: library },
    {
      code: "let at: Temporal.Instant | undefined;\nconst zone = Temporal.Now.timeZoneId();",
      filename: library,
    },
    {
      code: 'import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";\nconst at = Temporal.Instant.from(text);',
      filename: library,
    },
    {
      code: `${effectImport}const at = DateTime.makeUnsafe(text);\nconst api = options.Temporal;\nconst names = { Temporal: 1 };`,
      filename: library,
    },
    {
      code: 'import { instantClock } from "@zotlit/obsidian-kit/worker/effect-clock.ts";\nconst spy = vi.spyOn(Temporal.Now, "instant");',
      filename: library,
    },
  ],
  invalid: [
    {
      code: `${effectImport}const at = Temporal.Instant.from(text);`,
      filename: library,
      errors: [temporal],
    },
    {
      code: `${effectImport}const at = Temporal.Now.instant();`,
      filename: library,
      errors: [temporal],
    },
    {
      code: `${effectImport}const wait = Temporal.Duration.from({ seconds: 5 });`,
      filename: library,
      errors: [temporal],
    },
    {
      code: `${effectImport}interface Use { readonly instant: Temporal.Instant }`,
      filename: library,
      errors: [temporal],
    },
    {
      code: `${effectImport}const is = (u: unknown) => u instanceof Temporal.Instant;`,
      filename: library,
      errors: [temporal],
    },
    {
      code: 'import { instantClock } from "@zotlit/plugin-kernel/worker/effect-clock.ts";\nconst spy = vi.spyOn(Temporal.Now, "instant");',
      filename: library,
      errors: [temporal],
    },
  ],
});

const timer = { messageId: "timer" };

tester.run("timer-in-effect", timerInEffect, {
  valid: [
    { code: "const id = window.setTimeout(save, 250);", filename: library },
    {
      code: `${effectImport}class Hover { hold() { this.id = this.win.setInterval(tick, 50); } }`,
      filename: library,
    },
    {
      code: `${effectImport}const wait = Effect.gen(function* () { yield* Effect.sleep("1 second"); });`,
      filename: library,
    },
    {
      code: `${effectImport}const publish = Effect.gen(function* () { queueMicrotask(() => emit(file)); });`,
      filename: library,
    },
    {
      code: `${effectImport}const wait = Effect.gen(function* () { yield* Effect.sync(() => node.win.clearTimeout(id)); });`,
      filename: library,
    },
    {
      code: `${effectImport}const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 5));\nexport const later = () => wait();\nexport const read = Effect.sync(() => 1);`,
      filename: library,
    },
    {
      code: `${effectImport}it.effect("waits", () => Effect.promise(() => new Promise((r) => setTimeout(r, 5))));`,
      filename: "/repo/packages/plugin-kernel/src/example.test.ts",
    },
  ],
  invalid: [
    {
      code: `${effectImport}const wait = Effect.gen(function* () { node.win.setTimeout(done, 5); });`,
      filename: library,
      errors: [timer],
    },
    {
      code: 'import { Effect } from "./effect.ts";\nconst wait = Effect.promise(() => new Promise<void>((resolve) => { activeWindow.setTimeout(resolve, 5); }));',
      filename: library,
      errors: [timer],
    },
    {
      code: `${effectImport}const wait = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));`,
      filename: library,
      errors: [timer],
    },
    {
      code: `${effectImport}const wait = Effect.tryPromise(() => new Promise<void>((resolve) => { activeWindow.setTimeout(resolve, 5); }));`,
      filename: library,
      errors: [timer],
    },
    {
      code: `${effectImport}const poll = Effect.sync(() => window.setInterval(sample, 4));`,
      filename: library,
      errors: [timer],
    },
    {
      code: `${effectImport}const hop = Effect.fn("hop")(function* () { setImmediate(next); });`,
      filename: library,
      errors: [timer],
    },
    {
      code: `${effectImport}const hop = Effect.promise(() => new Promise<void>((resolve) => queueMicrotask(resolve)));`,
      filename: library,
      errors: [timer],
    },
    {
      code: 'import { Effect as E } from "effect";\nconst wait = E.gen(function* () { win.setTimeout(done, 5); });',
      filename: library,
      errors: [timer],
    },
    {
      code: 'import * as Effect from "effect/Effect";\nconst wait = Effect.gen(function* () { setTimeout(done, 5); });',
      filename: library,
      errors: [timer],
    },
    {
      code: `${effectImport}const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 5));\nconst run = Effect.promise(() => wait());`,
      filename: library,
      errors: [timer],
    },
    {
      code: `${effectImport}function pause() { return new Promise<void>((resolve) => activeWindow.setTimeout(resolve, 5)); }\nconst wait = () => pause();\nconst run = Effect.promise(wait);`,
      filename: library,
      errors: [timer],
    },
    {
      code: `${effectImport}const fake = { read: () => Effect.promise(() => new Promise((r) => setTimeout(r, 5))) };\nit.effect("reads", () => fake.read());`,
      filename: "/repo/packages/plugin-kernel/src/example.test.ts",
      errors: [timer],
    },
  ],
});

tester.run("no-plain-service-adapters", noPlainServiceAdapters, {
  valid: [
    {
      code: 'import { Template } from "#services/template/service";',
      filename: "/repo/packages/plugin-kernel/src/render.ts",
    },
    {
      code: 'import { plain } from "./plain";',
      filename: "/repo/packages/plugin-kernel/src/text.ts",
    },
  ],
  invalid: [
    {
      code: 'import type { PlainTemplate } from "#services/template/plain";',
      filename: "/repo/packages/plugin-kernel/src/render.ts",
      errors: [{ messageId: "adapter" }],
    },
    {
      code: 'import { plain } from "../plain";',
      filename:
        "/repo/apps/obsidian/src/services/template/__fixtures__/plain.ts",
      errors: [{ messageId: "adapter" }],
    },
    {
      code: 'export type { Plain } from "../template/plain.ts";',
      filename: "/repo/apps/obsidian/src/services/profile/service.test.ts",
      errors: [{ messageId: "adapter" }],
    },
    {
      code: 'export * from "#services/pandoc/render-cache/plain";',
      filename: "/repo/packages/plugin-kernel/src/render.ts",
      errors: [{ messageId: "adapter" }],
    },
    {
      code: 'const adapter = import("#services/template/plain");',
      filename: "/repo/packages/plugin-kernel/src/render.ts",
      errors: [{ messageId: "adapter" }],
    },
    {
      code: 'import { plain } from "#core/x/plain.ts";',
      filename: join(
        import.meta.dirname,
        "./__fixtures__/services/annotations/src/core/x/user.ts",
      ),
      errors: [{ messageId: "adapter" }],
    },
  ],
});

tester.run("no-hand-subscribe", noHandSubscribe, {
  valid: [
    "bridge.subscribe(service.changes, paint);",
    "subscribe(runtime, service.changes, paint);",
    "runtime.runFork(Effect.flatMap(NoteFeature, (s) => s.createNote(item)));",
    "yield* forkEach(tag.changes, handle);",
  ],
  invalid: [
    {
      code: "Effect.runFork(Stream.runForEach(reads.Changes(), (event) => Effect.sync(() => events.push(event))));",
      errors: [{ messageId: "subscribe" }],
    },
    {
      code: "const fiber = runtime.runFork(Stream.runForEach(stream, paint));",
      errors: [{ messageId: "subscribe" }],
    },
    {
      code: "const fiber = runFork(Stream.runForEach(stream, paint));",
      errors: [{ messageId: "subscribe" }],
    },
  ],
});

const fiberImports = 'import { Effect, Fiber } from "effect";\n';
const wait = [{ messageId: "wait" }];

tester.run("join-forked", joinForked, {
  valid: [
    `${fiberImports}joinForked(Effect.sync(() => run(effect)))`,
    `${fiberImports}Effect.gen(function* () { const fiber = yield* Effect.forkChild(effect); return yield* Fiber.join(fiber); })`,
    `${fiberImports}Effect.forkIn(effect, scope).pipe(Effect.flatMap((fiber) => Fiber.join(fiber)))`,
    `${fiberImports}Effect.suspend(() => { const latest = this.latest; return Fiber.join(latest); })`,
    `${fiberImports}Effect.flatMap(fork, (fiber) => restore(Fiber.join(fiber)))`,
  ],
  invalid: [
    {
      code: `${fiberImports}Effect.suspend(() => Fiber.join(run(effect)))`,
      errors: wait,
    },
    {
      code: `${fiberImports}Effect.gen(function* () { const fiber = run(effect); return yield* Fiber.join(fiber); })`,
      errors: wait,
    },
    {
      code: `${fiberImports}Effect.sync(() => run(effect)).pipe(Effect.flatMap((fiber) => Fiber.join(fiber)))`,
      errors: wait,
    },
    {
      code: `${fiberImports}Effect.flatMap(Effect.sync(() => runner.run(effect)), (fiber) => Fiber.await(fiber))`,
      errors: [{ messageId: "wait", data: { wait: "await" } }],
    },
    {
      code: `${fiberImports}Effect.gen(function* () { const fiber = yield* Effect.sync(() => run(effect)); return yield* Fiber.join(fiber); })`,
      errors: wait,
    },
    {
      code: 'import { Effect, Fiber as F } from "effect";\nEffect.suspend(() => F.join(runtime.runFork(effect)))',
      errors: wait,
    },
  ],
});

const buildRuntimeError = [{ messageId: "build" }];

tester.run("build-runtime-in-tests", buildRuntimeInTests, {
  valid: [
    'import { startRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";',
    'import { buildRuntime } from "./other.ts";',
    'import * as Layers from "@zotlit/plugin-kernel/effect-layer.ts";\nLayers.startRuntime(layer, stack);',
  ],
  invalid: [
    {
      code: 'import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";',
      errors: buildRuntimeError,
    },
    {
      code: 'import { buildRuntime as build } from "@zotlit/plugin-kernel/effect-layer.ts";',
      errors: buildRuntimeError,
    },
    {
      code: 'export { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";',
      errors: buildRuntimeError,
    },
    {
      code: 'import * as Layers from "@zotlit/plugin-kernel/effect-layer.ts";\nLayers.buildRuntime(layer, stack);',
      errors: buildRuntimeError,
    },
  ],
});

tester.run("no-hand-subscribe pipe forms", noHandSubscribe, {
  valid: [
    "runtime.runFork(stream.pipe(Stream.map(toRow), Stream.runCollect));",
    "runtime.runFork(stream.pipe(Stream.map(toRow), Stream.runDrain));",
  ],
  invalid: [
    {
      code: "runtime.runFork(stream.pipe(Stream.runForEach(paint)));",
      errors: [{ messageId: "subscribe" }],
    },
    {
      code: "runtime.runFork(Stream.runForEach(stream, paint).pipe(Effect.catchCause(log)));",
      errors: [{ messageId: "subscribe" }],
    },
    {
      code: "runtime.runFork(pipe(stream, Stream.runForEach(paint)));",
      errors: [{ messageId: "subscribe" }],
    },
    {
      code: "runtime.runFork(stream.pipe(Stream.tap(paint), Stream.runDrain));",
      errors: [{ messageId: "subscribe" }],
    },
    {
      code: "runtime.runFork(Stream.runDrain(stream.pipe(Stream.tap(paint))));",
      errors: [{ messageId: "subscribe" }],
    },
    {
      code: "const run = stream.pipe(Stream.runForEach(paint));\nruntime.runFork(run);",
      errors: [{ messageId: "subscribe" }],
    },
  ],
});

const atomImport = 'import * as Atom from "effect/reactivity/Atom";\n';

tester.run("family-key", familyKey, {
  valid: [
    `${atomImport}Atom.family((path: string) => Atom.make(path));`,
    `${atomImport}Atom.family((page: number) => Atom.make(page));`,
    `${atomImport}Atom.family((side: "left" | "right") => Atom.make(side));`,
    "family((file: TFile) => make(file));",
    `${atomImport}const row = (path: string) => Atom.make(path);\nAtom.family(row);`,
    `${atomImport}function row(path: string) { return Atom.make(path); }\nAtom.family(row);`,
    `${atomImport}type Path = string;\nAtom.family((path: Path) => Atom.make(path));`,
    `${atomImport}import type { Brand } from "effect";\ntype Path = string & Brand.Brand<"Path">;\nAtom.family((path: Path) => Atom.make(path));`,
    `${atomImport}import type { Brand } from "effect";\nAtom.family((path: Brand.Branded<string, "Path">) => Atom.make(path));`,
    {
      // An alias in another file.
      filename: join(packages, "citations/src/core/pandoc/formats.ts"),
      code: `${atomImport}import type { Format } from "./ast.ts";\nAtom.family((format: Format) => Atom.make(format));`,
    },
  ],
  invalid: [
    {
      code: `${atomImport}Atom.family((file: TFile) => Atom.make(file.path));`,
      errors: [{ messageId: "key" }],
    },
    {
      code: `${atomImport}Atom.family((key) => Atom.make(key));`,
      errors: [{ messageId: "key" }],
    },
    {
      code: `${atomImport}Atom.family(makeRow);`,
      errors: [{ messageId: "key" }],
    },
    {
      code: `${atomImport}type Ref = { readonly path: string };\nAtom.family((ref: Ref) => Atom.make(ref.path));`,
      errors: [{ messageId: "key" }],
    },
    {
      code: `${atomImport}type Key = string | TFile;\nAtom.family((key: Key) => Atom.make(key));`,
      errors: [{ messageId: "key" }],
    },
    {
      code: `${atomImport}const row = (file: TFile) => Atom.make(file.path);\nAtom.family(row);`,
      errors: [{ messageId: "key" }],
    },
    {
      code: 'import { family, make } from "effect/reactivity/Atom";\nfamily((file: TFile) => make(file.path));',
      errors: [{ messageId: "key" }],
    },
    {
      code: 'import { Atom } from "effect/reactivity";\nAtom.family((file: TFile) => Atom.make(file.path));',
      errors: [{ messageId: "key" }],
    },
  ],
});

tester.run("sync-async-dispose", syncAsyncDispose, {
  valid: [
    "const held = { [Symbol.dispose]() { close(); } };",
    "const held = { async [Symbol.asyncDispose]() { await close(); } };",
    "const held = { [Symbol.asyncDispose]: () => worker.terminate() };",
    "class Held { async [Symbol.asyncDispose]() { return closeAll(); } }",
    "class Held { [Symbol.asyncDispose](): Promise<void> { return Promise.resolve(this.inner[Symbol.asyncDispose]()); } }",
  ],
  invalid: [
    {
      code: "class Held { [Symbol.asyncDispose]() { this.close(); return Promise.resolve(); } }",
      errors: [{ messageId: "sync" }],
    },
    {
      code: "const held = { [Symbol.asyncDispose]: () => Promise.resolve() };",
      errors: [{ messageId: "sync" }],
    },
    {
      code: "const held = { [Symbol.asyncDispose]: async () => { closed = true; } };",
      errors: [{ messageId: "sync" }],
    },
    {
      code: "class Held { async [Symbol.asyncDispose]() { this.close(); } }",
      errors: [{ messageId: "sync" }],
    },
  ],
});

const effectOnly = 'import { Effect } from "effect";\n';

tester.run("no-signal-in-effect-api", noSignalInEffectApi, {
  valid: [
    `${effectOnly}const read = (path: string) => Effect.tryPromise((signal) => fetch(path, { signal }));`,
    "function run<A>(effect: Effect.Effect<A>, signal: AbortSignal): Promise<A> { return runtime.runPromise(effect, { signal }); }",
    "const load = (signal: AbortSignal) => fetch(url, { signal });",
  ],
  invalid: [
    {
      code: `${effectOnly}const read = (path: string, signal: AbortSignal) => Effect.tryPromise(() => fetch(path, { signal }));`,
      errors: [{ messageId: "signal" }],
    },
    {
      code: "function read(path: string, { signal }: { signal?: AbortSignal }): Effect.Effect<Uint8Array> { return reads.read(path, signal); }",
      errors: [{ messageId: "signal" }],
    },
    {
      code: "interface Reads { read(path: string, signal: AbortSignal): Effect.Effect<Uint8Array>; }",
      errors: [{ messageId: "signal" }],
    },
    {
      code: "type Reads = { read: (options: { readonly signal: AbortSignal }) => Effect.Effect<void> };",
      errors: [{ messageId: "signal" }],
    },
    {
      code: `${effectOnly}const read = Effect.fn("Reads.read")(function* (signal: AbortSignal) { yield* Effect.void; });`,
      errors: [{ messageId: "signal" }],
    },
  ],
});

tester.run("atom-registry-make", atomRegistryMake, {
  valid: [
    'import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";\nmakeViewRegistry(context);',
    'import { makeAtomRegistry } from "@zotlit/plugin-kernel/atom-registry.ts";\nmakeAtomRegistry({ idleTTL: 0 });',
    'import type * as AtomRegistry from "effect/reactivity/AtomRegistry";\nlet held: AtomRegistry.AtomRegistry | undefined;',
    "Registry.make();",
  ],
  invalid: [
    {
      code: 'import * as AtomRegistry from "effect/reactivity/AtomRegistry";\nAtomRegistry.make();',
      errors: [{ messageId: "make" }],
    },
    {
      code: 'import * as AtomRegistry from "effect/reactivity/AtomRegistry";\nAtomRegistry.make({ defaultIdleTTL: 0 });',
      errors: [{ messageId: "make" }],
    },
    {
      code: 'import { make } from "effect/reactivity/AtomRegistry";\nmake();',
      errors: [{ messageId: "make" }],
    },
    {
      code: 'import { AtomRegistry } from "effect/reactivity";\nAtomRegistry.make();',
      errors: [{ messageId: "make" }],
    },
    {
      code: 'import * as Reactivity from "effect/reactivity";\nReactivity.AtomRegistry.make();',
      errors: [{ messageId: "make" }],
    },
    {
      code: 'import * as AtomRegistry from "effect/reactivity/AtomRegistry";\nEffect.provide(program, AtomRegistry.layer);',
      errors: [{ messageId: "make" }],
    },
    {
      code: 'import * as AtomRegistry from "effect/reactivity/AtomRegistry";\nEffect.provide(program, AtomRegistry.layerOptions({ defaultIdleTTL: 0 }));',
      errors: [{ messageId: "make" }],
    },
    {
      code: 'import { layer } from "effect/reactivity/AtomRegistry";\nEffect.provide(program, layer);',
      errors: [{ messageId: "make" }],
    },
    {
      code: 'import * as AtomRegistry from "effect/reactivity/AtomRegistry";\nconst { make } = AtomRegistry;\nmake();',
      errors: [{ messageId: "make" }],
    },
  ],
});

const ledgerTag =
  'import { Context, Effect } from "effect";\nclass Ledger extends Context.Service<Ledger, Shape>()("zotlit/ledger/Ledger") {}\n';

tester.run("service-method-span", serviceMethodSpan, {
  valid: [
    `${ledgerTag}Ledger.of({ get: Effect.fn("Ledger.get")((key: string) => Effect.succeed(key)) });`,
    `${ledgerTag}Ledger.of({ search: Effect.fn("Ledger.local.search")(function* (query: string) { return query; }) });`,
    `${ledgerTag}Ledger.of({ rows: Effect.fnUntraced(function* (count: number) { return count; }) });`,
    `${ledgerTag}Ledger.of({ refresh: Effect.void, pick: (notes: readonly string[]) => notes[0] });`,
    `${ledgerTag}const get = Effect.fn("Ledger.get")(function* (key: string) { return key; });\nLedger.of({ get });`,
    'import { Effect } from "effect";\nGroup.of({ Find: (request: Request) => Effect.succeed(request) });',
  ],
  invalid: [
    {
      code: `${ledgerTag}Ledger.of({ get: (key: string) => Effect.succeed(key) });`,
      errors: [{ messageId: "span" }],
    },
    {
      code: `${ledgerTag}const get = (key: string) => Effect.gen(function* () { return key; });\nLedger.of({ get });`,
      errors: [{ messageId: "span" }],
    },
    {
      code: `${ledgerTag}Ledger.of({ get: Effect.fn("Ledger.read")((key: string) => Effect.succeed(key)) });`,
      errors: [{ messageId: "name" }],
    },
    {
      code: `${ledgerTag}const get = Effect.fn("UseLedger.get")(function* (key: string) { return key; });\nLedger.of({ get });`,
      errors: [{ messageId: "name" }],
    },
    {
      code: `${ledgerTag}const impl = { get: (key: string) => Effect.succeed(key) };\nLedger.of(impl);`,
      errors: [{ messageId: "span" }],
    },
    {
      code: `${ledgerTag}Ledger.of({ get: Effect.fn(function* (key: string) { return key; }) });`,
      errors: [{ messageId: "span" }],
    },
    {
      code: `${ledgerTag}Layer.effect(Ledger, Effect.gen(function* () { return { get: (key: string) => Effect.succeed(key) }; }));`,
      errors: [{ messageId: "span" }],
    },
    {
      code: `${ledgerTag}const makeLedger = Effect.gen(function* () { return { get: Effect.fn("Other.get")((key: string) => Effect.succeed(key)) }; });\nLayer.effect(Ledger, makeLedger);`,
      errors: [{ messageId: "name" }],
    },
  ],
});

const ledgerFile =
  'import { Context, Layer } from "effect";\nexport class Ledger extends Context.Service<Ledger, Shape>()("zotlit/ledger/Ledger") {}\n';

tester.run("layer-name", layerName, {
  valid: [
    `${ledgerFile}export const layerLedger = Layer.effect(Ledger, makeLedger);`,
    `${ledgerFile}export function layerLedgerFrom(source: Source) { return Layer.effect(Ledger, makeLedger(source)); }`,
    `${ledgerFile}export const graph = Layer.mergeAll(layerLedger, layerOther);`,
    'import { Layer } from "effect";\nexport const pluginGraph = Layer.effect(Other, makeOther);',
  ],
  invalid: [
    {
      code: `${ledgerFile}export const LedgerLive = Layer.effect(Ledger, makeLedger);`,
      errors: [{ messageId: "name" }],
    },
    {
      code: `${ledgerFile}export const LedgerWired = Layer.provide(Layer.succeed(Ledger, impl), layerOther);`,
      errors: [{ messageId: "name" }],
    },
    {
      // A layer in another file than its tag.
      filename: join(
        packages,
        "plugin-services/src/obsidian/use-ledger/memory.ts",
      ),
      code: 'import { Layer } from "effect";\nimport { UseLedger } from "./service.ts";\nexport const UseLedgerMemory = Layer.succeed(UseLedger, memoryLedger);',
      errors: [{ messageId: "name" }],
    },
    {
      code: `${ledgerFile}export const ledgerLayer = (source: Source) => Layer.succeed(Ledger, makeLedger(source));`,
      errors: [{ messageId: "name" }],
    },
    {
      code: `${ledgerFile}export function provideLedger(source: Source) { return Layer.effect(Ledger)(makeLedger(source)).pipe(Layer.provide(layerOther)); }`,
      errors: [{ messageId: "name" }],
    },
  ],
});
