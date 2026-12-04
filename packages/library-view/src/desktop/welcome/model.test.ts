import { it } from "@effect/vitest";
import { Effect, Layer, Queue } from "effect";
import { expect } from "vitest";

import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { requestWelcome, setConverted } from "./model.ts";

import { makeWelcomeHost, whenAtom } from "#__fixtures__/welcome.ts";
import { Release } from "#obsidian/release/service.ts";

const aborted = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    if (signal.aborted) return resume(Effect.void);
    signal.addEventListener("abort", () => resume(Effect.void), {
      once: true,
    });
  });

const openHost = Effect.fnUntraced(function* () {
  return yield* Effect.acquireDisposable(
    Effect.promise(() => makeWelcomeHost()),
  );
});

it.effect(
  "shares the connection read across leaves and keeps each session's gestures separate",
  () =>
    Effect.gen(function* () {
      const host = yield* openHost();
      const first = yield* Effect.acquireDisposable(
        Effect.sync(() => host.openSession()),
      );
      const second = yield* Effect.acquireDisposable(
        Effect.sync(() => host.openSession()),
      );
      yield* whenAtom(
        host.registry,
        first.model.state,
        (state) => state.connection.status === "connected",
      );
      yield* whenAtom(
        host.registry,
        second.model.state,
        (state) => state.connection.status === "connected",
      );
      host.registry.update(first.model.session, requestWelcome);
      host.registry.update(first.model.session, setConverted(true));
      expect(first.state().requests).toBe(1);
      expect(first.state().converted).toBe(true);
      expect(second.state().requests).toBe(0);
      expect(second.state().converted).toBe(false);
      expect(host.reads()).toBe(1);
    }),
);

it.effect(
  "reads again after a database change and keeps the count on unrelated settings and refresh requests",
  () =>
    Effect.gen(function* () {
      const host = yield* openHost();
      const leaf = yield* Effect.acquireDisposable(
        Effect.sync(() => host.openSession()),
      );
      yield* whenAtom(
        host.registry,
        leaf.model.state,
        (state) => state.connection.status === "connected",
      );
      host.publish({ _tag: "changed" });
      yield* whenAtom(
        host.registry,
        leaf.model.loaded,
        (loaded) => host.reads() >= 2 && !loaded.waiting,
      );
      expect(host.reads()).toBe(2);
      const settings = yield* Effect.provideContext(
        PluginSettings,
        host.context,
      );
      yield* settings.update({ "welcome.steps-shown": true });
      host.publish({ _tag: "refresh-requested" });
      yield* whenAtom(
        host.registry,
        leaf.model.state,
        (state) => state.stepsShown,
      );
      expect(host.reads()).toBe(2);
    }),
);

it.effect("invalidates the cached count while every leaf is closed", () =>
  Effect.gen(function* () {
    const host = yield* openHost();
    const first = host.openSession();
    yield* whenAtom(
      host.registry,
      first.model.state,
      (state) => state.connection.status === "connected",
    );
    first[Symbol.dispose]();
    host.publish({ _tag: "changed" });
    const next = yield* Effect.acquireDisposable(
      Effect.sync(() => host.openSession()),
    );
    yield* whenAtom(
      host.registry,
      next.model.state,
      (state) => state.connection.status === "connected" && host.reads() >= 2,
    );
    expect(host.reads()).toBe(2);
  }),
);

it.effect(
  "interrupts a connection wait when a refresh replaces it and when the last leaf closes",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<void>();
      const cancelled = yield* Queue.unbounded<void>();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeWelcomeHost({
            services: Layer.mock(QueryClients, {
              client: stubService<QueryClients["Service"]["client"]>(
                "QueryClient",
                {},
              ),
              peek: () => Effect.succeed(null),
              invalidate: () => Effect.void,
              read: () =>
                Effect.gen(function* () {
                  yield* Queue.offer(started, undefined);
                  return yield* Effect.never;
                }).pipe(Effect.ensuring(Queue.offer(cancelled, undefined))),
            }),
          }),
        ),
      );
      const leaf = host.openSession();
      yield* Queue.take(started);
      host.publish({ _tag: "changed" });
      yield* Queue.take(started);
      yield* Queue.take(cancelled);
      leaf[Symbol.dispose]();
      yield* Queue.take(cancelled);
      expect(Queue.sizeUnsafe(started)).toBe(0);
      expect(Queue.sizeUnsafe(cancelled)).toBe(0);
    }),
);

it.effect(
  "updates vault evidence on folder and template changes, with no read for other settings",
  () =>
    Effect.gen(function* () {
      const vault = new MemoryVault();
      let evidenceReads = 0;
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeWelcomeHost({
            sources: { vault },
            services: Layer.mock(Release, {
              version: "2.2.0",
              hasV1Templates: (path) =>
                Effect.sync(() => {
                  evidenceReads += 1;
                  return vault.getFileByPath(`${path}/zt-note.eta.md`) !== null;
                }),
            }),
          }),
        ),
      );
      const leaf = yield* Effect.acquireDisposable(
        Effect.sync(() => host.openSession()),
      );
      const settings = yield* Effect.provideContext(
        PluginSettings,
        host.context,
      );
      yield* settings.update({ "template.folder": "templates" });
      yield* whenAtom(
        host.registry,
        leaf.model.state,
        (state) => state.templateFolder === "templates",
      );
      const before = evidenceReads;
      yield* settings.update({ "welcome.steps-shown": true });
      yield* whenAtom(
        host.registry,
        leaf.model.state,
        (state) => state.stepsShown,
      );
      expect(evidenceReads).toBe(before);
      vault.addFolder(leaf.state().literatureFolder);
      const file = vault.add("templates/zt-note.eta.md");
      yield* whenAtom(
        host.registry,
        leaf.model.state,
        (state) => state.literatureFolderExists && state.v1TemplatesPresent,
      );
      vault.rename(file, "templates/Converted.md");
      yield* whenAtom(
        host.registry,
        leaf.model.state,
        (state) => !state.v1TemplatesPresent,
      );
      vault.add("templates/zt-note.eta.md");
      yield* whenAtom(
        host.registry,
        leaf.model.state,
        (state) => state.v1TemplatesPresent,
      );
      vault.remove("templates/zt-note.eta.md");
      yield* whenAtom(
        host.registry,
        leaf.model.state,
        (state) => !state.v1TemplatesPresent,
      );
    }),
);

it.effect("cancels the real cached read only after its last leaf closes", () =>
  Effect.gen(function* () {
    const pending = yield* Queue.unbounded<{
      signal: AbortSignal;
      result: PromiseWithResolvers<{ itemCount: number }>;
    }>();
    const host = yield* Effect.acquireDisposable(
      Effect.promise(() =>
        makeWelcomeHost({
          count: (signal) => {
            const result = Promise.withResolvers<{ itemCount: number }>();
            Queue.offerUnsafe(pending, { signal, result });
            return result.promise;
          },
        }),
      ),
    );
    const first = host.openSession();
    const second = host.openSession();
    const firstRead = yield* Queue.take(pending);
    first[Symbol.dispose]();
    firstRead.result.resolve({ itemCount: 4 });
    yield* whenAtom(
      host.registry,
      second.model.state,
      (state) =>
        "itemCount" in state.connection && state.connection.itemCount === 4,
    );
    expect(Queue.sizeUnsafe(pending)).toBe(0);
    expect(firstRead.signal.aborted).toBe(false);
    host.publish({ _tag: "changed" });
    const secondRead = yield* Queue.take(pending);
    second[Symbol.dispose]();
    yield* aborted(secondRead.signal);
    expect(Queue.sizeUnsafe(pending)).toBe(0);
    const reopened = yield* Effect.acquireDisposable(
      Effect.sync(() => host.openSession()),
    );
    const thirdRead = yield* Queue.take(pending);
    thirdRead.result.resolve({ itemCount: 5 });
    yield* whenAtom(
      host.registry,
      reopened.model.state,
      (state) =>
        "itemCount" in state.connection && state.connection.itemCount === 5,
    );
    expect(Queue.sizeUnsafe(pending)).toBe(0);
  }),
);
