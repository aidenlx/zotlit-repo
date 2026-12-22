import type { MetadataEvent } from "#obsidian-metadata-cache.ts";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Exit, Layer, Queue, Scope } from "effect";
import { TFile } from "obsidian";
import { expect } from "vitest";

import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";

import { MemoryMetadataCache } from "./__fixtures__/obsidian-metadata-cache.ts";

import {
  layerMetadataCacheFrom,
  MetadataCache,
} from "#obsidian-metadata-cache.ts";

const NAMES = ["changed", "deleted", "resolve", "resolved"] as const;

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
