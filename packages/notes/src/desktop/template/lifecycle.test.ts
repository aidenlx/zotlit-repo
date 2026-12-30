import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect, expectTypeOf, vi } from "vitest";

import { layerHostApp } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { layerTemplateMigration, TemplateMigration } from "./migration.ts";

import {
  createTemplateHost,
  templateOf,
  templateOver,
} from "#__fixtures__/template.ts";
import { TemplateDataError } from "#obsidian/template/data.ts";
import { Template } from "#obsidian/template/service.ts";

it.effect(
  "adopts the vault's case for the template folder at layout ready",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost({
        "Templates/zotlit-note.liquid.md": "Loaded {{ zt.title }}",
      });
      const context = yield* Layer.build(templateOver(host));
      yield* Context.get(context, Template).wait;
      yield* TestClock.adjust(500);
      const settings = yield* Context.get(context, PluginSettings).current;
      expect(settings["template.folder"]).toBe("Templates");
      const renderResult = yield* Context.get(context, Template).render(
        "note",
        {
          title: "Paper",
        },
      );
      expect(renderResult).toBe("Loaded Paper");
    }),
);

it.effect(
  "adopts the vault's case when the template folder setting changes",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost({
        "templates/zotlit-note.liquid.md": "First",
        "Archive/zotlit-note.liquid.md": "Second",
      });
      const context = yield* Layer.build(templateOver(host));
      const settings = Context.get(context, PluginSettings);
      const template = Context.get(context, Template);
      yield* template.wait;
      yield* settings.update({ "template.folder": "archive" });
      yield* TestClock.adjust(500);
      const current = yield* settings.current;
      expect(current["template.folder"]).toBe("Archive");
      const renderResult = yield* template.render("note", { title: "Paper" });
      expect(renderResult).toBe("Second");
    }),
);

it.effect("keeps a template folder that the vault does not hold", () =>
  Effect.gen(function* () {
    const host = createTemplateHost();
    const context = yield* Layer.build(templateOver(host));
    const settings = yield* Context.get(context, PluginSettings).current;
    expect(settings["template.folder"]).toBe("templates");
  }),
);

it.effect("runtime disposal waits for a document write that has started", () =>
  Effect.gen(function* () {
    const host = createTemplateHost();
    const context = yield* Effect.context<never>();
    const stack = yield* Effect.acquireDisposable(
      Effect.promise(async () => new AsyncDisposableStack()),
    );
    const runtime = buildRuntime(
      templateOver(host).pipe(
        Layer.provideMerge(Layer.succeedContext(context)),
      ),
      stack,
    );
    yield* Effect.promise(() => runtime.context());
    const template = Object.assign(runtime.runSync(Template), {
      bridge: effectBridge(runtime),
    });
    const started = yield* Queue.unbounded<void>();
    const writing = Promise.withResolvers<void>();
    const create = host.vault.create.bind(host.vault);
    vi.spyOn(host.vault, "create").mockImplementation(async (path, source) => {
      Queue.offerUnsafe(started, undefined);
      await writing.promise;
      return create(path, source);
    });
    const created = expect(
      template.bridge.runPromise(
        template.createPartial("authors", { source: "Authors" }),
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    yield* Queue.take(started);
    let disposed = false;
    const closing = runtime.dispose().then(() => {
      disposed = true;
    });
    yield* Effect.promise(() => created);
    expect(disposed).toBe(false);
    writing.resolve();
    yield* Effect.promise(() => closing);
    expect(disposed).toBe(true);
    expect(host.vault.contents.get("templates/zotlit-partial.authors.md")).toBe(
      "Authors",
    );
  }),
);

it.effect("runtime disposal waits for a partial unpack that has started", () =>
  Effect.gen(function* () {
    const host = createTemplateHost();
    const context = yield* Effect.context<never>();
    const stack = yield* Effect.acquireDisposable(
      Effect.promise(async () => new AsyncDisposableStack()),
    );
    const runtime = buildRuntime(
      templateOver(host).pipe(
        Layer.provideMerge(Layer.succeedContext(context)),
      ),
      stack,
    );
    yield* Effect.promise(() => runtime.context());
    const template = Object.assign(runtime.runSync(Template), {
      bridge: effectBridge(runtime),
    });
    yield* template.wait;
    const plan = template.bridge.runSync(
      template.planPartialUnpack([
        { name: "venue-line", language: "liquid", source: "{{ zt.venue }}" },
      ]),
    );
    const started = yield* Queue.unbounded<void>();
    const writing = Promise.withResolvers<void>();
    const create = host.vault.create.bind(host.vault);
    vi.spyOn(host.vault, "create").mockImplementation(async (path, source) => {
      Queue.offerUnsafe(started, undefined);
      await writing.promise;
      return create(path, source);
    });
    const unpacked = expect(
      template.bridge.runPromise(template.unpackPartials(plan)),
    ).rejects.toMatchObject({ name: "AbortError" });
    yield* Queue.take(started);
    let disposed = false;
    const closing = runtime.dispose().then(() => {
      disposed = true;
    });
    yield* Effect.promise(() => unpacked);
    expect(disposed).toBe(false);
    writing.resolve();
    yield* Effect.promise(() => closing);
    expect(
      host.vault.contents.has("templates/zotlit-partial.venue-line.md"),
    ).toBe(true);
  }),
);

it.effect("a later folder change supersedes a pending folder read", () =>
  Effect.gen(function* () {
    const host = createTemplateHost({
      "templates/zotlit-note.liquid.md": "Initial",
      "slow/zotlit-note.liquid.md": "Slow",
      "latest/zotlit-note.liquid.md": "Latest",
    });
    const services = yield* Layer.build(templateOver(host));
    const template = Context.get(services, Template);
    yield* template.wait;
    const settings = Context.get(services, PluginSettings);
    const started = yield* Queue.unbounded<void>();
    const slow = Promise.withResolvers<string>();
    const read = host.vault.cachedRead.getMockImplementation()!;
    host.vault.cachedRead.mockImplementation((file) => {
      if (file.path !== "slow/zotlit-note.liquid.md") return read(file);
      Queue.offerUnsafe(started, undefined);
      return slow.promise;
    });
    const changes = yield* Queue.unbounded<void>();
    yield* Stream.runForEach(template.compileEvents, () =>
      Queue.offer(changes, undefined),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    yield* settings.update({ "template.folder": "slow" });
    yield* Queue.take(started);
    yield* settings.update({ "template.folder": "latest" });
    yield* Queue.take(changes);
    const renderResult = yield* template.render("note", {});
    expect(renderResult).toBe("Latest");
    slow.resolve("Slow");
    const waitUntilSettledResult = yield* template.waitUntilSettled(500);
    expect(waitUntilSettledResult).toBe("settled");
    const afterSettle = yield* template.render("note", {});
    expect(afterSettle).toBe("Latest");
  }),
);

it.effect("settlement includes an edit queued during a slow flush", () =>
  Effect.gen(function* () {
    const path = "templates/zotlit-note.liquid.md";
    const host = createTemplateHost({ [path]: "Initial" });
    const template = yield* templateOf(host);
    const started = yield* Queue.unbounded<void>();
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    host.vault.cachedRead
      .mockImplementationOnce(() => {
        Queue.offerUnsafe(started, undefined);
        return first.promise;
      })
      .mockImplementationOnce(() => {
        Queue.offerUnsafe(started, undefined);
        return second.promise;
      });
    host.vault.modifyFile(path, "First edit");
    yield* TestClock.adjust(500);
    yield* Queue.take(started);
    const settledRender = yield* template
      .waitUntilSettled(2000)
      .pipe(
        Effect.andThen(template.render("note", {})),
        Effect.forkChild({ startImmediately: true }),
      );
    host.vault.modifyFile(path, "Second edit");
    first.resolve("First edit");
    yield* TestClock.adjust(500);
    yield* Queue.take(started);
    second.resolve("Second edit");
    const settledRenderResult = yield* Fiber.join(settledRender);
    expect(settledRenderResult).toBe("Second edit");
  }),
);

it.effect(
  "TemplateMigration refuses on an external failure and names its cause",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost({
        "templates/zotlit-note.liquid.md": "Note",
      });
      const cause = new Error("verification data unavailable");
      const services = yield* Layer.build(
        layerTemplateMigration({
          loadVerificationData: () =>
            Effect.fail(TemplateDataError.make({ cause })),
          openPrompt: Effect.void,
        }).pipe(
          Layer.provide(layerBuiltGraph),
          Layer.provideMerge(templateOver(host)),
          Layer.provide(layerHostApp(host.app)),
        ),
      );
      const migration = Context.get(services, TemplateMigration);
      expectTypeOf<Effect.Error<typeof migration.convert>>().toExtend<{
        readonly _tag: string;
      }>();
      const convertResult = yield* migration.convert;
      expect(convertResult).toMatchObject({
        outcome: "refused",
        diagnostic: {
          code: "conversion-failed",
          message: "verification data unavailable",
        },
      });
    }),
);

it.effect(
  "lets the plugin start while the templates of the conversion check load",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost();
      const reading = yield* Deferred.make<void>();
      const layer = layerTemplateMigration({
        loadVerificationData: () => Effect.never,
        openPrompt: Effect.void,
      }).pipe(
        Layer.provide(
          Layer.mock(Template, {
            getLegacyTemplateDocuments: Deferred.succeed(
              reading,
              undefined,
            ).pipe(Effect.andThen(Effect.never)),
          }),
        ),
        Layer.provide(layerBuiltGraph),
        Layer.provide(templateOver(host)),
        Layer.provide(layerHostApp(host.app)),
      );
      const built = yield* Layer.build(layer).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.await(reading);
      expect(built.pollUnsafe()).toBeDefined();
    }),
);

it.effect("a citation write keeps its VaultError", () =>
  Effect.gen(function* () {
    const host = createTemplateHost();
    const template = yield* templateOf(host);
    const cause = new Error("disk is full");
    vi.spyOn(host.vault, "create").mockRejectedValueOnce(cause);
    const error = yield* Effect.flip(template.materializeCitationTemplate);
    expect(error).toMatchObject({
      _tag: "VaultError",
      operation: "create",
      cause,
    });
  }),
);
