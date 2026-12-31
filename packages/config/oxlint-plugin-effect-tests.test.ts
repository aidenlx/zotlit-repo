import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { pluginCodeSettings } from "./oxlint-plugin-code.ts";
import {
  noEffectRunInTest,
  noLiveTest,
  noLocalLogger,
  noNoticeMock,
  noRealTimerInEffectTest,
  serviceStub,
  typedFake,
} from "./oxlint-plugin-effect-tests.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const packages = join(import.meta.dirname, "__fixtures__/workspace/packages");
const tester = new RuleTester({
  cwd: join(packages, "obsidian-kit/src"),
  languageOptions: { parserOptions: { lang: "ts" } },
});

const effect = 'import { Effect } from "effect";\n';
const kernelTest = (name: string) => join(packages, "plugin-kernel/src", name);
const run = [{ messageId: "run" }];

tester.run("no-effect-run-in-test", noEffectRunInTest, {
  valid: [
    `${effect}it.effect("reads", () => Effect.gen(function* () { yield* read; }))`,
    `${effect}export const ledger = () => Effect.runSync(make);`,
    `${effect}it("renders", () => { expect(render()).toBe("x"); })`,
    `${effect}it("records", () => { runtime.runSync(Effect.void); })`,
    'import type { Effect } from "effect";\nit("reads", () => { Effect.runSync(read); })',
    'import { runSync } from "./worker";\nit("reads", () => { runSync(read); })',
    {
      code: 'import * as Effect from "./effect-runtime.ts";\nit("runs", () => { Effect.runSync(read); })',
      filename: kernelTest("effect-runtime.test.ts"),
    },
    {
      code: 'import { runSyncWith } from "./effect-worker-runtime.ts";\nit("runs", () => { runSyncWith(context)(read); })',
      filename: kernelTest("effect-worker-runtime.test.ts"),
    },
    `import { it as fx } from "@effect/vitest";\n${effect}fx.effect("reads", () => Effect.sync(() => Effect.runSync(read)))`,
    `import { effect as fx } from "@effect/vitest";\n${effect}fx("reads", () => Effect.sync(() => Effect.runSync(read)))`,
    `${effect}const fx = it.effect;\nfx("reads", () => Effect.sync(() => Effect.runSync(read)))`,
    `${effect}const fx = (name: string, body: () => unknown) => it.effect(name, body);\nfx("reads", () => Effect.sync(() => Effect.runSync(read)))`,
    `import { describe as it } from "vitest";\n${effect}it("suite", () => { const ledger = Effect.runSync(make); })`,
    `${effect}const run = Effect.runSync;\nconst ledger = run(make);`,
  ],
  invalid: [
    {
      code: `${effect}it("reads", async () => { expect(await Effect.runPromise(read)).toBe(1); })`,
      errors: run,
    },
    {
      code: 'import { Effect } from "effect";\ntest.only("reads", () => { Effect.runSync(read); })',
      errors: run,
    },
    {
      code: `${effect}it.each([1, 2])("reads %i", async (n) => { await Effect.runPromiseExit(read(n)); })`,
      errors: run,
    },
    {
      code: `${effect}describe("x", () => { it("forks", () => { const f = Effect.runFork(read); }); })`,
      errors: run,
    },
    {
      code: 'import { Effect as E } from "effect";\nit("reads", () => { E.runSync(read); })',
      errors: run,
    },
    {
      code: 'import * as NativeEffect from "effect/Effect";\nit("reads", () => { NativeEffect.runSync(read); })',
      errors: run,
    },
    {
      code: 'import { runSyncWith } from "@zotlit/plugin-kernel/effect-runtime.ts";\nit("reads", () => { runSyncWith(context)(read); })',
      errors: run,
    },
    {
      code: 'import { runPromise as go } from "effect/Effect";\nit("reads", async () => { await go(read); })',
      errors: run,
    },
    {
      code: 'import * as Effect from "./effect-runtime.ts";\nit("runs", () => { Effect.runSync(read); })',
      filename: kernelTest("effect-bridge.test.ts"),
      errors: run,
    },
    {
      code: 'import { Effect } from "./effect.ts";\nit("runs", () => { Effect.runSync(read); })',
      filename: kernelTest("effect-runtime.test.ts"),
      errors: run,
    },
    {
      code: 'import { Effect } from "./effect-worker.ts";\nit("runs", () => { Effect.runSync(read); })',
      filename: kernelTest("effect-log.test.ts"),
      errors: run,
    },
    {
      code: `import { it as spec } from "vitest";\n${effect}spec("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `import * as Vitest from "vitest";\n${effect}Vitest.it("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `import { test as base } from "vitest";\n${effect}const spec = base.extend({});\nspec("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `${effect}const spec = it;\nspec("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `${effect}const spec = test.skip;\nspec("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `${effect}const each = it.each([1, 2]);\neach("reads %i", (n) => { Effect.runSync(read(n)); })`,
      errors: run,
    },
    {
      code: `${effect}const { it: spec } = await import("vitest");\nspec("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `${effect}const spec = (name: string, body: () => void) => it(name, body);\nspec("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `${effect}function spec(name: string, body: () => void) { return it.skip(name, body); }\nspec("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `${effect}(it as Spec)("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
    {
      code: `${effect}layer(Probe)("probe", (spec) => { spec("reads", () => { Effect.runSync(read); }); })`,
      errors: run,
    },
    {
      code: `${effect}const run = Effect.runSync;\nit("reads", () => { run(read); })`,
      errors: run,
    },
    {
      code: `import { it as spec } from "./effect-vitest.ts";\n${effect}spec("reads", () => { Effect.runSync(read); })`,
      filename: kernelTest("effect-log.test.ts"),
      errors: run,
    },
    {
      code: `import it from "./tester.ts";\n${effect}it("reads", () => { Effect.runSync(read); })`,
      errors: run,
    },
  ],
});

const live = [{ messageId: "live" }];

tester.run("no-live-test", noLiveTest, {
  valid: [
    'it.effect("waits", () => TestClock.withLive(Effect.sleep("10 millis")))',
    'import { live } from "./queries.ts";\nit("reads", () => { live(query); })',
    'it("reads", () => { expect(source.live).toBe(true); })',
    'it("reads", () => { const { live } = source; })',
    'it("reads", () => { rows.filter((it) => it.live); })',
    'import { describe } from "@effect/vitest";\ndescribe("live", () => {})',
  ],
  invalid: [
    { code: 'it.live("waits", () => Effect.sleep(1))', errors: live },
    { code: 'it.live.each([1])("waits", () => Effect.sleep(1))', errors: live },
    { code: 'it["live"]("waits", () => Effect.sleep(1))', errors: live },
    { code: "const waits = it.live;", errors: live },
    {
      code: 'describe.skip("suite", (it) => { it.live("waits", () => Effect.sleep(1)); })',
      errors: live,
    },
    {
      code: 'const suite = (it: Methods) => { it.live("waits", () => Effect.sleep(1)); };',
      errors: live,
    },
    { code: "const { live: waits } = it;", errors: live },
    {
      code: 'import { it as spec } from "@effect/vitest";\nspec.live("waits", () => Effect.sleep(1))',
      errors: live,
    },
    {
      code: 'import { live as waits } from "@effect/vitest";\nwaits("waits", () => Effect.sleep(1))',
      errors: live,
    },
    {
      code: 'import * as Spec from "@effect/vitest";\nSpec.live("waits", () => Effect.sleep(1))',
      errors: live,
    },
    {
      code: 'const { live } = await import("@effect/vitest");',
      errors: live,
    },
    {
      code: 'layer(Probe)("probe", (spec) => { spec.live("waits", () => Effect.sleep(1)); })',
      errors: live,
    },
    {
      code: 'layer(Probe)("probe", ({ live }) => { live("waits", () => Effect.sleep(1)); })',
      errors: live,
    },
    {
      code: 'import { live } from "./effect-vitest.ts";\nlive("waits", () => Effect.sleep(1))',
      filename: kernelTest("effect-log.test.ts"),
      errors: live,
    },
  ],
});

const timer = [{ messageId: "timer" }];
const poll = [{ messageId: "poll" }];
const flush = [{ messageId: "flush" }];
const appTest = join("/repo/apps/obsidian/src/lint", "probe.test.ts");

tester.run("no-real-timer-in-effect-test", noRealTimerInEffectTest, {
  valid: [
    "const start = Effect.yieldNow;",
    "Effect.repeat(Effect.yieldNow, { times: 50, until: done });",
    "Effect.repeat(read, { times: 50 });",
    "function* poll() { for (let i = 0; i < 50 && !ready(); i++) yield* Effect.yieldNow; }",
    "function* work() { for (let i = 0; i < 50; i++) { yield* read; yield* Effect.yieldNow; } }",
    'it.effect("waits", () => Effect.gen(function* () { yield* Effect.sleep("1 second"); yield* TestClock.adjust("1 second"); }))',
    'it("waits", async () => { await delay(50); })',
    'it.effect("waits", () => TestClock.withLive(Effect.sleep("10 millis")))',
    "const wait = () => delay(5);",
    'it("shows", async () => { await vi.waitFor(() => expect(row).toBeDefined()); })',
    'it("shows", async () => { await expect.poll(() => rows.length).toBe(1); })',
    {
      code: 'import { waitFor } from "./wait.ts";\nit.effect("waits", () => Effect.promise(() => waitFor(check)))',
      filename: appTest,
    },
    'it.effect("expires", () => Effect.gen(function* () { yield* TestClock.adjust("1 millis"); yield* TestClock.adjust(500); }))',
    'it("expires", async () => { await vi.advanceTimersByTimeAsync(1); await vi.waitFor(() => expect(row).toBeDefined()); })',
    `const spec = it;\nspec("waits", async () => { await delay(50); })`,
  ],
  invalid: [
    {
      filename: join(packages, "account/src/core/account-failures.test.ts"),
      code: `${effect}Effect.repeat(Effect.yieldNow, { times: 20 });
Effect.repeat(Effect.yieldNow, { times: 20 });
Effect.repeat(Effect.yieldNow, { times: 50 });`,
      errors: [
        { messageId: "yields", line: 3 },
        { messageId: "yields", line: 4 },
      ],
    },
    {
      code: `${effect}const settle = Effect.repeat(Effect.yieldNow, { times: 50 });`,
      errors: [{ messageId: "yields" }],
    },
    {
      code: 'import { Effect as E } from "effect"; E.yieldNow.pipe(E.repeat({ times: turns }));',
      errors: [{ messageId: "yields" }],
    },
    {
      code: "pipe(Effect.yieldNow, Effect.repeat({ times: 10 }));",
      errors: [{ messageId: "yields" }],
    },
    {
      code: "function* settle() { for (let i = 0; i < 50; i++) { yield* Effect.yieldNow; } }",
      errors: [{ messageId: "yields" }],
    },
    {
      code: 'it.effect("waits", () => Effect.promise(() => delay(50)))',
      errors: timer,
    },
    {
      code: 'it.effect("waits", () => Effect.promise(() => new Promise((r) => setTimeout(r, 50))))',
      errors: timer,
    },
    {
      code: 'it.live("waits", () => Effect.promise(() => delay(50)))',
      errors: timer,
    },
    {
      code: 'it.effect("yields", () => Effect.gen(function* () { yield* Effect.promise(() => yieldToMain()); }))',
      errors: timer,
    },
    {
      code: 'it.effect.each([1])("waits", () => Effect.sync(() => window.setTimeout(done, 5)))',
      errors: timer,
    },
    {
      code: 'it.effect("fakes", () => Effect.sync(() => { vi.useFakeTimers(); vi.advanceTimersByTime(50); }))',
      errors: [...timer, ...timer],
    },
    {
      code: 'layer(Probe)("probe", (it) => { it.effect("waits", () => Effect.promise(() => delay(5))); })',
      errors: timer,
    },
    {
      code: 'it.effect("waits", () => Effect.promise(() => vi.waitFor(() => expect(row).toBeDefined())))',
      errors: poll,
    },
    {
      code: 'it.effect("waits", () => Effect.promise(() => vi.waitUntil(() => ready)))',
      errors: poll,
    },
    {
      code: 'it.effect("waits", () => Effect.promise(() => expect.poll(() => rows.length).toBe(1)))',
      errors: poll,
    },
    {
      code: 'import { it as effectIt } from "@effect/vitest";\neffectIt.effect("waits", () => Effect.promise(() => delay(50)))',
      errors: timer,
    },
    {
      code: 'it.effect("flushes", () => Effect.gen(function* () { yield* TestClock.adjust("0 millis"); }))',
      errors: flush,
    },
    {
      code: 'it.effect("flushes", () => Effect.gen(function* () { yield* TestClock.adjust(0); }))',
      errors: flush,
    },
    {
      code: 'it("flushes", async () => { await vi.advanceTimersByTimeAsync(0); })',
      errors: [{ messageId: "timerFlush" }],
    },
    {
      code: 'it("flushes", async () => { vi.advanceTimersByTime(0); })',
      errors: [{ messageId: "timerFlush" }],
    },
    {
      code: 'it("flushes", async () => { await vi.waitFor(() => {}); })',
      errors: [{ messageId: "timerFlush" }],
    },
    {
      code: 'const settle = TestClock.adjust(Duration.zero);\nit.effect("flushes", () => settle)',
      errors: flush,
    },
    {
      code: 'import { vi as v } from "vitest";\nit.effect("waits", () => Effect.promise(() => v.waitFor(() => ready)))',
      errors: poll,
    },
    {
      code: 'import { expect as check } from "vitest";\nit.effect("waits", () => Effect.promise(() => check.poll(() => rows.length).toBe(1)))',
      errors: poll,
    },
    {
      code: 'import { TestClock as Clock } from "effect/testing";\nimport { Duration as Span } from "effect";\nit.effect("flushes", () => Clock.adjust(Span.zero))',
      errors: flush,
    },
    {
      code: `const fx = it.effect;\nfx("waits", () => Effect.promise(() => delay(50)))`,
      errors: timer,
    },
    {
      code: `import { effect } from "@effect/vitest";\neffect("waits", () => Effect.promise(() => delay(50)))`,
      errors: timer,
    },
    {
      code: `import * as EffectVitest from "@effect/vitest";\nEffectVitest.it.effect("waits", () => Effect.promise(() => delay(50)))`,
      errors: timer,
    },
    {
      code: `const fx = (name: string, body: () => unknown) => it.effect(name, body);\nfx("waits", () => Effect.promise(() => delay(50)))`,
      errors: timer,
    },
    {
      code: `layer(Probe)("probe", (spec) => { spec.effect("waits", () => Effect.promise(() => delay(50))); })`,
      errors: timer,
    },
    {
      code: `const { it: spec } = await import("@effect/vitest");\nspec.effect("waits", () => Effect.promise(() => delay(50)))`,
      errors: timer,
    },
    {
      code: `import { it as spec } from "./effect-vitest.ts";\nspec.effect("waits", () => Effect.promise(() => delay(50)))`,
      filename: kernelTest("effect-log.test.ts"),
      errors: timer,
    },
    {
      code: `import { effect as fx } from "./effect-vitest.ts";\nfx("waits", () => Effect.promise(() => delay(50)))`,
      filename: kernelTest("effect-log.test.ts"),
      errors: timer,
    },
    {
      code: `import { delay as pause } from "./wait.ts";\nit.effect("waits", () => Effect.promise(() => pause(50)))`,
      errors: timer,
    },
    {
      code: `const v = vi;\nit.effect("waits", () => Effect.promise(() => v.waitFor(() => ready)))`,
      errors: poll,
    },
    {
      code: `const check = expect;\nit.effect("waits", () => Effect.promise(() => check.poll(() => rows.length).toBe(1)))`,
      errors: poll,
    },
    {
      code: `const Clock = TestClock;\nit.effect("flushes", () => Clock.adjust(0))`,
      errors: flush,
    },
  ],
});

const inPlugin = <T extends object>(each: T) => ({
  ...each,
  settings: pluginCodeSettings,
});

const mock = [{ messageId: "mock" }];

tester.run("no-notice-mock", noNoticeMock, {
  valid: [
    'vi.mock("@zotlit/obsidian-kit/notifier.ts")',
    'vi.mock("preact/compat", async (importOriginal) => ({ ...(await importOriginal()) }))',
  ],
  invalid: [
    {
      code: 'vi.mock("@zotlit/obsidian-kit/notice.ts", async (importOriginal) => ({ ...(await importOriginal()) }))',
      errors: mock,
    },
    { code: 'vi.mock("@zotlit/obsidian-kit/toast.ts")', errors: mock },
    {
      code: 'import { vi as v } from "vitest";\nv.mock("@zotlit/obsidian-kit/notice.ts")',
      errors: mock,
    },
    { code: 'vi.doMock("@zotlit/obsidian-kit/notice.ts")', errors: mock },
    {
      code: 'const v = vi;\nv.mock("@zotlit/obsidian-kit/notice.ts")',
      errors: mock,
    },
  ].map(inPlugin),
});

const stub = [{ messageId: "stub" }];

tester.run("service-stub", serviceStub, {
  valid: [
    'Layer.succeed(Reads, stubService<Reads["Service"]>("Reads", { current }))',
    'const service = context.unsafeMap.get(key) as Reads["Service"];',
    'const options = { retry: 1 } as Options["retry"];',
  ],
  invalid: [
    {
      code: 'Layer.succeed(Reads, { current } as Reads["Service"])',
      errors: stub,
    },
    {
      code: 'Layer.succeed(Reads, { current } as unknown as Reads["Service"])',
      errors: stub,
    },
    {
      code: 'Layer.succeed(Reads, { current } satisfies Partial<Reads["Service"]> as unknown as Reads["Service"])',
      errors: stub,
    },
  ],
});

const layerFake = [{ messageId: "layer" }];
const hostFake = [{ messageId: "host" }];
const serviceFake = [{ messageId: "service" }];
const neverFake = [{ messageId: "never" }];
const withStub = [{ stubService: true }];
const layer = 'import { Effect, Layer } from "effect";\n';
const host = 'import type { App, CachedMetadata, TFile } from "obsidian";\n';

tester.run("typed-fake", typedFake, {
  valid: [
    `${layer}Layer.mock(Reads, { current });`,
    `${layer}Layer.succeed(Reads, Reads.of({ current }));`,
    `${layer}Layer.succeed(Reads, stubService<Reads["Service"]>("Reads", { current }));`,
    `${host}const app = stubService<App>("App", { vault });`,
    `${host}const cache: CachedMetadata = { frontmatter: {} };`,
    `${host}const app = host.app as unknown as App;`,
    `${layer}layerHost({ vault: host.vault });`,
    `${layer}const sources = { vault: host.vault as unknown as VaultSource };`,
    `${host}const target = event.target as HTMLElement;`,
    "const shape = { hoverEl } as unknown as { hoverEl: HTMLElement };",
    "const value = read() as never;",
    `${layer}const items = [1, 2] as const;`,
    `${layer}Layer.succeed(Reads, { current } as unknown as Reads["Service"]);`,
    'import type { App } from "./app";\nconst app = { vault } as unknown as App;',
    "const deps = { profile } satisfies Partial<ViewDeps> as ViewDeps;",
    "format([{ citationKey } satisfies Partial<Item> as Item]);",
    `${host}const app = { vault } satisfies Partial<App> as App;`,
  ],
  invalid: [
    {
      code: `${layer}Layer.succeed(Reads, reads as never);`,
      errors: layerFake,
    },
    {
      code: `${layer}Layer.mock(Reads, { current } as never);`,
      errors: layerFake,
    },
    {
      code: `${layer}Layer.succeed(Reads)(reads as unknown as Reads);`,
      errors: layerFake,
    },
    {
      code: `${layer}Layer.succeed(Reads, Reads.of({ current } as never));`,
      errors: layerFake,
    },
    {
      code: `${layer}Effect.provideService(effect, Reads, reads as never);`,
      errors: layerFake,
    },
    {
      code: `${layer}layerVaultFrom(vault as unknown as VaultSource);`,
      errors: layerFake,
    },
    {
      code: `${layer}layerHostApp(host.app as unknown as App);`,
      errors: layerFake,
    },
    {
      code: `${layer}layerHost({ vault: host.vault as unknown as VaultSource });`,
      errors: layerFake,
    },
    {
      code: `${host}const app = { vault } as unknown as App;`,
      options: withStub,
      errors: hostFake,
    },
    {
      code: `${host}const app = { vault } as App;`,
      options: withStub,
      errors: hostFake,
    },
    {
      code: `${host}const file = { path: "a.md" } as TFile;`,
      options: withStub,
      errors: hostFake,
    },
    {
      code: `${host}const files = [{ path: "a.md" } as unknown as TFile];`,
      options: withStub,
      errors: hostFake,
    },
    {
      code: 'import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";\nconst vault = { read } as unknown as Vault["Service"] & {};',
      options: withStub,
      errors: hostFake,
    },
    {
      code: 'import type { ObsidianEnv } from "./obsidian-env.ts";\nconst env = { app } as unknown as ObsidianEnv;',
      filename: join(packages, "obsidian-kit/src/probe.test.ts"),
      options: withStub,
      errors: hostFake,
    },
    {
      code: 'import type { Leaf } from "obsidian";\nconst leaf = { view } as unknown as Partial<Leaf>;',
      options: withStub,
      errors: hostFake,
    },
    {
      code: "const deps = { profile } as unknown as ViewDeps;",
      options: withStub,
      errors: serviceFake,
    },
    {
      code: 'const profile = { current } as unknown as ViewDeps["profile"];',
      options: withStub,
      errors: serviceFake,
    },
    {
      code: 'const settings = { current } as unknown as Pick<PluginSettings["Service"], "current">;',
      options: withStub,
      errors: serviceFake,
    },
    {
      code: "new View({ refresh: () => done } as never);",
      options: withStub,
      errors: neverFake,
    },
    {
      code: "const deps = { refresh } as unknown as never;",
      options: withStub,
      errors: neverFake,
    },
    {
      code: "const deps = { profile } satisfies Partial<ViewDeps> as ViewDeps;",
      options: withStub,
      errors: serviceFake,
    },
    {
      code: "const deps = { profile } as unknown as ViewDeps;",
      errors: [{ messageId: "serviceTyped" }],
    },
    {
      code: `${host}const app = { vault } as App;`,
      errors: [{ messageId: "hostTyped" }],
    },
    {
      code: "format([{ citationKey } as never]);",
      errors: [{ messageId: "neverTyped" }],
    },
  ],
});

const local = [{ messageId: "local" }];

tester.run("no-local-logger", noLocalLogger, {
  valid: [
    'import { Logger } from "effect";\nconst sink = Logger.make(() => {});',
    'import type { Logger } from "effect";\nlet loggers: typeof Logger.CurrentLoggers;',
    'import { Layer as Logger } from "./layers.ts";\nconst wide = Logger.layer;',
    'import { References } from "effect";\nreadsLevel(References.MinimumLogLevel);',
    {
      code: 'import { Logger } from "effect";\nconst logs = Logger.layer([sink]);',
      filename: kernelTest("worker/effect-log-port.test.ts"),
    },
  ],
  invalid: [
    ...[
      'import { Logger } from "effect";\nrun.pipe(Effect.provide(Logger.layer([sink])));',
      'import { Logger } from "effect";\nrun.pipe(Effect.provideService(Logger.CurrentLoggers, new Set([sink])));',
      'import { References } from "effect";\nrun.pipe(Effect.provideService(References.CurrentLoggers, new Set([sink])));',
      'import { Logger as L } from "effect";\nconst logs = L.layer([sink]);',
      'import { Logger } from "effect";\nconst logs = Logger["layer"]([sink]);',
      'import * as Logger from "effect/Logger";\nconst logs = Logger.layer([sink]);',
      'import * as Fx from "effect";\nconst logs = Fx.Logger.layer([sink]);',
      'import { layer } from "effect/Logger";\nconst logs = layer([sink]);',
      'import { CurrentLoggers as Loggers } from "effect/References";\nconst tag = Loggers;',
      'import { Logger } from "effect";\nconst L = Logger;\nconst logs = L.layer([sink]);',
      'import { Logger } from "effect";\nconst { layer: over } = Logger;\nconst logs = over([sink]);',
    ].map((code) => ({ code, errors: local })),
    {
      code: 'import { Logger } from "effect";\nconst logs = Logger.layer([sink]);',
      filename: kernelTest("effect-stream.test.ts"),
      errors: local,
    },
  ].map(inPlugin),
});
