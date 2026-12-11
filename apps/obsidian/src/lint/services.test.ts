import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import {
  buildRuntimeInTests,
  cliCommandRegistration,
  clockTime,
  effectNativeResources,
  interruptPredicate,
  joinForked,
  noDefaultRuntime,
  noHandSubscribe,
  noLegacyService,
  noNanoevents,
  noPlainServiceAdapters,
  layerStreamConsumer,
  obsidianCapabilities,
  scopeClosed,
  scopedRunner,
  serviceTagId,
  temporalInEffect,
  timerInEffect,
  workerRpc,
} from "../../../../packages/config/oxlint-plugin-services.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  cwd: import.meta.dirname,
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
      filename: join(
        import.meta.dirname,
        "../../../../packages/plugin-kernel/src/probe.ts",
      ),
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
const library = "/repo/packages/plugin-kernel/src/example.ts";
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
      code: 'import { plain } from "./plain";',
      filename: "/repo/apps/obsidian/src/services/template/__fixtures__.ts",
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
        "../../../../packages/config/__fixtures__/services/annotations/src/core/x/user.ts",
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
