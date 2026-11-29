import { join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import {
  noEffectRunInTest,
  noNoticeMock,
  noRealTimerInEffectTest,
  serviceStub,
  typedFake,
} from "../../../../packages/config/oxlint-plugin-effect-tests.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  cwd: import.meta.dirname,
  languageOptions: { parserOptions: { lang: "ts" } },
});

const effect = 'import { Effect } from "effect";\n';
const kernelTest = (name: string) =>
  join(import.meta.dirname, "../../../../packages/plugin-kernel/src", name);
const run = [{ messageId: "run" }];

tester.run("no-effect-run-in-test", noEffectRunInTest, {
  valid: [
    `${effect}it.effect("reads", () => Effect.gen(function* () { yield* read; }))`,
    `${effect}it.live("waits", () => Effect.sleep(1))`,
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
      filename: kernelTest("effect-entry.test.ts"),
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
  ],
});

const timer = [{ messageId: "timer" }];
const poll = [{ messageId: "poll" }];
const flush = [{ messageId: "flush" }];
const appTest = join(import.meta.dirname, "probe.test.ts");

tester.run("no-real-timer-in-effect-test", noRealTimerInEffectTest, {
  valid: [
    'it.effect("waits", () => Effect.gen(function* () { yield* Effect.sleep("1 second"); yield* TestClock.adjust("1 second"); }))',
    'it("waits", async () => { await delay(50); })',
    'it.live("waits", () => Effect.promise(() => delay(50)))',
    'it.effect.live("waits", () => Effect.promise(() => new Promise((r) => setTimeout(r, 5))))',
    "const wait = () => delay(5);",
    'it("shows", async () => { await vi.waitFor(() => expect(row).toBeDefined()); })',
    'it("shows", async () => { await expect.poll(() => rows.length).toBe(1); })',
    {
      code: 'import { waitFor } from "./wait.ts";\nit.effect("waits", () => Effect.promise(() => waitFor(check)))',
      filename: appTest,
    },
    'it.effect("expires", () => Effect.gen(function* () { yield* TestClock.adjust("1 millis"); yield* TestClock.adjust(500); }))',
    'it("expires", async () => { await vi.advanceTimersByTimeAsync(1); await vi.waitFor(() => expect(row).toBeDefined()); })',
  ],
  invalid: [
    {
      code: 'it.effect("waits", () => Effect.promise(() => delay(50)))',
      errors: timer,
    },
    {
      code: 'it.effect("waits", () => Effect.promise(() => new Promise((r) => setTimeout(r, 50))))',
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
  ],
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
  ],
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
      filename: join(
        import.meta.dirname,
        "../../../../packages/obsidian-kit/src/probe.test.ts",
      ),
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
