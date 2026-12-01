import type {
  MetadataCacheSource,
  MetadataEvent,
} from "#obsidian-metadata-cache.ts";
import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import type {
  CachedMetadata,
  MetadataCache as MetadataCacheApi,
} from "obsidian";
import { TFile } from "obsidian";
import { expect } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";

import { MemoryMetadataCache } from "./__fixtures__/obsidian-metadata-cache.ts";

import { ObsidianApp } from "#obsidian-app.ts";
import {
  layerMetadataCache,
  layerMetadataCacheFrom,
  MetadataCache,
} from "#obsidian-metadata-cache.ts";
class HandlerFailed extends Schema.TaggedError<
  HandlerFailed,
  { readonly brand: unique symbol }
>()("HandlerFailed", { message: Schema.String }) {}

const NAMES = ["changed", "deleted", "resolve", "resolved"] as const;

function appMetadataCache(source: MetadataCacheSource): MetadataCacheApi {
  return source as MetadataCacheApi;
}

function file(path: string): TFile {
  const file = new TFile();
  file.path = path;
  return file;
}

const open = Effect.fnUntraced(function* (layer: Layer.Layer<MetadataCache>) {
  const scopeResult = yield* Effect.scope;
  const scope = yield* Scope.fork(scopeResult);
  const context = yield* Layer.buildWithScope(layer, scope);
  return { scope, metadata: Context.get(context, MetadataCache) };
});

const changedPaths = Effect.fnUntraced(function* (
  metadata: MetadataCache["Service"],
) {
  const paths = yield* Queue.unbounded<string>();
  yield* forkEach(filterTag(metadata.changes, "changed"), (event) =>
    Queue.offer(paths, event.file.path),
  );
  return paths;
});

it.effect("owns one listener per event name until the layer closes", () =>
  Effect.gen(function* () {
    const cache = new MemoryMetadataCache();
    const { scope } = yield* open(layerMetadataCacheFrom(cache));
    expect(NAMES.map((name) => cache.listenerCount(name))).toEqual([
      1, 1, 1, 1,
    ]);
    yield* Scope.close(scope, Exit.void);
    expect(NAMES.map((name) => cache.listenerCount(name))).toEqual([
      0, 0, 0, 0,
    ]);
  }),
);

it.effect("reads the live layer's cache from ObsidianApp", () =>
  Effect.gen(function* () {
    const cache = new MemoryMetadataCache();
    const entry: CachedMetadata = { frontmatter: { title: "A" } };
    cache.setCache("a.md", entry);
    const { metadata } = yield* open(
      layerMetadataCache.pipe(
        Layer.provide(
          Layer.succeed(
            ObsidianApp,
            stubService<ObsidianApp["Service"]>("ObsidianApp", {
              metadataCache: appMetadataCache(cache),
            }),
          ),
        ),
      ),
    );
    const fileCache = yield* metadata.fileCache(file("a.md"));
    expect(fileCache).toBe(entry);
    const missingCache = yield* metadata.fileCache(file("b.md"));
    expect(missingCache).toBeNull();
  }),
);

it.effect("streams the events of every name in Obsidian's order", () =>
  Effect.gen(function* () {
    const cache = new MemoryMetadataCache();
    const { metadata } = yield* open(layerMetadataCacheFrom(cache));
    const received = yield* Queue.unbounded<MetadataEvent["_tag"]>();
    yield* forkEach(metadata.changes, (event) =>
      Queue.offer(received, event._tag),
    );
    const note = file("a.md");
    cache.change(note, {});
    cache.trigger("resolve", note);
    cache.delete(note);
    cache.resolve();
    cache.change(note, {});
    const tags = [];
    for (let i = 0; i < 5; i++) {
      const item = yield* Queue.take(received);
      tags.push(item);
    }
    expect(tags).toEqual([
      "changed",
      "resolve",
      "deleted",
      "resolved",
      "changed",
    ]);
  }),
);

it.effect(
  "hands each event to an idle consumer inside Obsidian's callback",
  () =>
    Effect.gen(function* () {
      const cache = new MemoryMetadataCache();
      const { metadata } = yield* open(layerMetadataCacheFrom(cache));
      const handled: string[] = [];
      yield* forkEach(filterTag(metadata.changes, "changed"), (event) => {
        handled.push(event.file.path);
      });
      cache.change(file("a.md"), {});
      expect(handled).toEqual(["a.md"]);
    }),
);

it.effect("carries Obsidian's arguments on each event", () =>
  Effect.gen(function* () {
    const cache = new MemoryMetadataCache();
    const { metadata } = yield* open(layerMetadataCacheFrom(cache));
    const fiber = yield* metadata.changes.pipe(
      Stream.take(2),
      Stream.runCollect,
      Effect.forkScoped({ startImmediately: true }),
    );
    const note = file("a.md");
    const entry: CachedMetadata = { frontmatter: { a: 1 } };
    cache.change(note, entry, "text");
    cache.delete(note);
    expect([...(yield* Fiber.join(fiber))]).toEqual([
      { _tag: "changed", file: note, data: "text", cache: entry },
      { _tag: "deleted", file: note, prevCache: entry },
    ]);
  }),
);

it.effect("reads a cache entry by path and the resolved links now", () =>
  Effect.gen(function* () {
    const cache = new MemoryMetadataCache();
    const entry: CachedMetadata = { frontmatter: { title: "A" } };
    cache.setCache("a.md", entry);
    const { metadata } = yield* open(layerMetadataCacheFrom(cache));
    const cacheResult = yield* metadata.cache("a.md");
    expect(cacheResult).toBe(entry);
    const missingCache = yield* metadata.cache("b.md");
    expect(missingCache).toBeNull();
    cache.resolvedLinks = { "a.md": { "b.md": 1 } };
    const resolvedLinks = yield* metadata.resolvedLinks;
    expect(resolvedLinks).toEqual({ "a.md": { "b.md": 1 } });
  }),
);

it.effect(
  "completes whenResolved at once when the cache is already resolved",
  () =>
    Effect.gen(function* () {
      const cache = new MemoryMetadataCache();
      cache.resolve();
      const { metadata } = yield* open(layerMetadataCacheFrom(cache));
      yield* metadata.whenResolved;
    }),
);

it.effect("completes whenResolved when the cache next resolves", () =>
  Effect.gen(function* () {
    const cache = new MemoryMetadataCache();
    const { metadata } = yield* open(layerMetadataCacheFrom(cache));
    const changed = yield* changedPaths(metadata);
    const done = yield* Deferred.make<void>();
    yield* metadata.whenResolved.pipe(
      Effect.andThen(Deferred.succeed(done, undefined)),
      Effect.forkScoped({ startImmediately: true }),
    );
    cache.change(file("a.md"), {});
    const item = yield* Queue.take(changed);
    expect(item).toBe("a.md");
    const isDone = yield* Deferred.isDone(done);
    expect(isDone).toBe(false);
    cache.resolve();
    yield* Deferred.await(done);
  }),
);

it.effect("logs a failed handler and keeps the subscription", () =>
  Effect.gen(function* () {
    const cache = new MemoryMetadataCache();
    const { metadata } = yield* open(layerMetadataCacheFrom(cache));
    const received = yield* Queue.unbounded<string>();
    const logs: unknown[] = [];
    yield* forkEach(filterTag(metadata.changes, "changed"), (event) =>
      event.file.path === "bad.md"
        ? Effect.fail(HandlerFailed.make({ message: "handler failed" }))
        : Queue.offer(received, event.file.path),
    ).pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => logs.push(message))]),
      ),
    );
    cache.change(file("bad.md"), {});
    cache.change(file("good.md"), {});
    const item = yield* Queue.take(received);
    expect(item).toBe("good.md");
    expect(logs).toHaveLength(1);
  }),
);
