import { it } from "@effect/vitest";
import { Context, Effect, Fiber, Layer, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect, expectTypeOf, vi } from "vitest";

import { layerHostApp } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { TemplateDataError } from "./data.ts";
import { layerTemplateMigration, TemplateMigration } from "./migration.ts";

import {
  createTemplateHost,
  templateOf,
  templateOver,
} from "#__fixtures__/template.ts";
import { Template } from "#obsidian/template/service.ts";

it.effect("a built Template exposes its first loaded template", () =>
  Effect.gen(function* () {
    const host = createTemplateHost({
      "templates/zotlit-note.liquid.md": "Loaded {{ zt.title }}",
    });
    const template = yield* templateOf(host);
    const renderResult = yield* template.render("note", { title: "Paper" });
    expect(renderResult).toBe("Loaded Paper");
  }),
);

it.effect(
  "adopts the vault's case for the template folder at layout ready",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost({
        "Templates/zotlit-note.liquid.md": "Loaded {{ zt.title }}",
      });
      const context = yield* Layer.build(templateOver(host));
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

it.effect(
  "throwing listeners receive later reconciliations and stop on disposal",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost({
        "templates/zotlit-note.liquid.md": "First",
      });
      const stack = yield* Effect.acquireDisposable(
        Effect.promise(async () => new AsyncDisposableStack()),
      );
      const context = yield* Effect.context<never>();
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
      const received = yield* Queue.unbounded<void>();
      let changes = 0;
      const unsubscribe = subscribe(runtime, template.changes, () => {
        Queue.offerUnsafe(received, undefined);
        if (++changes === 1) throw new Error("status listener failed");
      });
      const compiled = yield* Queue.unbounded<void>();
      let compilations = 0;
      const stopCompile = subscribe(runtime, template.compileEvents, () => {
        Queue.offerUnsafe(compiled, undefined);
        if (++compilations === 1) throw new Error("compile listener failed");
      });
      yield* Queue.take(received);
      const both = template.bridge
        .runPromise(template.refresh)
        .then(() => template.bridge.runPromise(template.refresh));
      yield* Effect.promise(() => both);
      yield* Queue.take(received);
      yield* Queue.take(received);
      yield* Queue.take(compiled);
      yield* Queue.take(compiled);
      stopCompile();
      unsubscribe();
      yield* Effect.promise(() => runtime.dispose());
      expect(template.bridge.runSync(template.render("note", {}))).toBe(
        "First",
      );
      yield* Effect.promise(() =>
        expect(
          template.bridge.runPromise(template.waitUntilSettled(500)),
        ).rejects.toMatchObject({
          name: "AbortError",
        }),
      );
      const afterClose = subscribe(runtime, template.changes, () => {
        throw new Error("closed subscriber");
      });
      host.vault.modifyFile("templates/zotlit-note.liquid.md", "After close");
      yield* TestClock.adjust(500);
      expect(template.bridge.runSync(template.render("note", {}))).toBe(
        "First",
      );
      afterClose();
    }),
);

it.effect("published vault edits reconcile on the Effect Clock", () =>
  Effect.gen(function* () {
    const host = createTemplateHost({
      "templates/zotlit-note.liquid.md": "Before",
    });
    const template = yield* templateOf(host);
    host.vault.modifyFile("templates/zotlit-note.liquid.md", "After");
    const settled = yield* template
      .waitUntilSettled(1000)
      .pipe(Effect.forkChild);
    yield* TestClock.adjust(500);
    const settledResult = yield* Fiber.join(settled);
    expect(settledResult).toBe("settled");
    const renderResult = yield* template.render("note", {});
    expect(renderResult).toBe("After");
  }),
);

it.effect("startup failure settles into the init-failed state", () =>
  Effect.gen(function* () {
    const host = createTemplateHost();
    vi.spyOn(host.vault, "getFolderByPath").mockImplementationOnce(() => {
      throw new Error("vault unavailable");
    });
    const template = yield* templateOf(host);
    const loaded = yield* template.loaded;
    expect(loaded).toBe(false);
    const waitUntilSettledResult = yield* template.waitUntilSettled(500);
    expect(waitUntilSettledResult).toBe("init-failed");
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

it.effect(
  "migration ignores late layout callbacks and stops its calls after disposal",
  () =>
    Effect.gen(function* () {
      const host = createTemplateHost();
      const callbacks: (() => void)[] = [];
      host.workspace.onLayoutReady = (callback) => {
        callbacks.push(callback);
      };
      const openPrompt = vi.fn();
      const context = yield* Effect.context<never>();
      const stack = yield* Effect.acquireDisposable(
        Effect.promise(async () => new AsyncDisposableStack()),
      );
      const runtime = buildRuntime(
        layerTemplateMigration({
          loadVerificationData: () => Effect.succeed(null),
          openPrompt,
        }).pipe(
          Layer.provideMerge(templateOver(host)),
          Layer.provide(layerHostApp(host.app)),
          Layer.provideMerge(Layer.succeedContext(context)),
        ),
        stack,
      );
      yield* Effect.promise(() => runtime.context());
      const migration = Object.assign(runtime.runSync(TemplateMigration), {
        bridge: effectBridge(runtime),
      });
      expect(callbacks).toHaveLength(2);
      yield* Effect.promise(() => runtime.dispose());
      host.vault.addFile("templates/zotlit-note.liquid.md", "Late inventory");
      for (const callback of callbacks) callback();
      const aborted = { name: "AbortError" };
      yield* Effect.promise(() =>
        migration.bridge.runPromise(migration.whenSettled),
      );
      expect(openPrompt).not.toHaveBeenCalled();
      yield* Effect.promise(() =>
        expect(
          migration.bridge.runPromise(migration.convert),
        ).rejects.toMatchObject(aborted),
      );
      yield* Effect.promise(() =>
        expect(
          migration.bridge.runPromise(migration.retryCleanup),
        ).rejects.toMatchObject(aborted),
      );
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

it.effect.each(["loaded", "init-failed"] as const)(
  "late status subscribers receive the initial %s state",
  (state) =>
    Effect.gen(function* () {
      const host = createTemplateHost({
        "templates/zotlit-note.liquid.md": "{% unknown_tag %}",
      });
      if (state === "init-failed") {
        vi.spyOn(host.vault, "getFolderByPath").mockImplementationOnce(() => {
          throw new Error("initial scan failed");
        });
      }
      const template = yield* templateOf(host);
      const first = yield* template.changes.pipe(
        Stream.runHead,
        Effect.timeoutOption(10),
        Effect.forkChild,
      );
      yield* TestClock.adjust(10);
      const firstResult = yield* Fiber.join(first);
      const replay = Option.getOrThrow(Option.getOrThrow(firstResult));
      expect(replay.state).toBe(state);
      if (state === "loaded")
        expect(replay.compileErrors.has("note")).toBe(true);
      else if (replay.state === "init-failed") {
        expect(replay.cause).toBeDefined();
      }
    }),
);

it.effect("a stalled source read does not block runtime disposal", () =>
  Effect.gen(function* () {
    const host = createTemplateHost({
      "templates/zotlit-note.liquid.md": "Loaded",
    });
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
    const stalled = Promise.withResolvers<string>();
    host.vault.cachedRead.mockImplementationOnce(() => {
      Queue.offerUnsafe(started, undefined);
      return stalled.promise;
    });
    const reading = template.bridge
      .runPromise(template.getTemplateSource("note"))
      .catch(() => undefined);
    yield* Queue.take(started);
    const closing = runtime.dispose();
    const disposed = yield* Effect.promise(() => closing).pipe(
      Effect.timeoutOption(10),
      Effect.forkChild,
    );
    yield* TestClock.adjust(10);
    const result = yield* Fiber.join(disposed);
    stalled.resolve("Late source");
    yield* Effect.promise(() => Promise.all([closing, reading]));
    expect(result).toMatchObject({ _tag: "Some" });
  }),
);

it.effect("Template keeps tagged render, conversion, and vault failures", () =>
  Effect.gen(function* () {
    const host = createTemplateHost({
      "templates/zotlit-note.eta.md": "Inert",
      "templates/zotlit-filename.liquid.md": "Title",
    });
    const template = yield* templateOf(host);
    expectTypeOf<Effect.Error<ReturnType<typeof template.render>>>().toExtend<{
      readonly _tag: string;
    }>();
    const error = yield* Effect.flip(template.render("missing", {}));
    expect(error).toMatchObject({
      _tag: "TemplateError",
      templateName: "missing",
    });
    const conversionError = yield* Effect.flip(
      template.convertLegacyLiteratureNoteTemplates({
        note: {},
        filename: {},
      }),
    );
    expect(conversionError).toMatchObject({
      _tag: "LegacyTemplateConversionError",
      code: "unsupported-legacy-template",
    });
    const cause = new Error("vault read failed");
    host.vault.cachedRead.mockRejectedValueOnce(cause);
    const vaultError = yield* Effect.flip(
      template.getTemplateSource("filename"),
    );
    expect(vaultError).toMatchObject({
      _tag: "VaultError",
      cause,
    });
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
          openPrompt: () => {},
        }).pipe(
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

it.effect("unload interrupts a reconcile in flight", () =>
  Effect.gen(function* () {
    const path = "templates/zotlit-note.liquid.md";
    const host = createTemplateHost({ [path]: "Loaded" });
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
    const stalled = Promise.withResolvers<string>();
    host.vault.cachedRead.mockImplementationOnce(() => {
      Queue.offerUnsafe(started, undefined);
      return stalled.promise;
    });
    host.vault.modifyFile(path, "Late source");
    yield* TestClock.adjust(500);
    yield* Queue.take(started);
    yield* Effect.promise(() => runtime.dispose());
    stalled.resolve("Late source");
    yield* Effect.promise(() => stalled.promise);
    expect(template.bridge.runSync(template.render("note", {}))).toBe("Loaded");
  }),
);

it.effect.each(["citation", "partial"] as const)(
  "a %s write keeps its VaultError",
  (kind) =>
    Effect.gen(function* () {
      const host = createTemplateHost();
      const template = yield* templateOf(host);
      const cause = new Error("disk is full");
      vi.spyOn(host.vault, "create").mockRejectedValueOnce(cause);
      const writing =
        kind === "citation"
          ? template.materializeCitationTemplate
          : template.createPartial("authors");
      const error = yield* Effect.flip(writing);
      expect(error).toMatchObject({
        _tag: "VaultError",
        operation: "create",
        cause,
      });
    }),
);
