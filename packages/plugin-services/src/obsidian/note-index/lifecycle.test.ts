import { it } from "@effect/vitest";
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Scope,
  Stream,
} from "effect";
import { expect } from "vitest";

import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";

import {
  buildNoteIndex,
  cache,
  createNoteHost,
  noteIndexOf,
  noteIndexOver,
  startup,
} from "./__fixtures__.ts";
import type { NoteIndexChange } from "./service.ts";
import { NoteIndex } from "./service.ts";

it.effect(
  "a failed metadata update leaves the next valid update consumable",
  () =>
    Effect.gen(function* () {
      const host = createNoteHost(
        { "paper.md": cache({}) },
        { enabledAtRuntime: true },
      );
      const index = yield* noteIndexOf(host);
      const file = host.vault.files.get("paper.md")!;
      const recursive: Record<string, unknown> = {};
      recursive["self"] = recursive;
      host.metadataCache.change(
        file,
        cache({ itemKey: "ABCD2345", properties: { recursive } }),
      );
      host.metadataCache.change(file, cache({ itemKey: "ZZZ99999" }));
      yield* index.whenSettled;
      const indexedItemKeys = yield* index.getIndexedItemKeys;
      expect(indexedItemKeys).toEqual(["ZZZ99999"]);
    }),
);

it.effect("a failed rename settles whenSettled before scope close", () =>
  Effect.gen(function* () {
    const host = createNoteHost(
      { "paper.txt": cache({}) },
      { enabledAtRuntime: true },
    );
    const index = yield* noteIndexOf(host);
    const recursive: Record<string, unknown> = {};
    recursive["self"] = recursive;
    host.metadataCache.setCache(
      "paper.txt",
      cache({ itemKey: "ABCD2345", properties: { recursive } }),
    );
    const file = host.vault.renameFile("paper.txt", "paper.md");
    yield* index.whenSettled;
    const indexedItemKeys = yield* index.getIndexedItemKeys;
    expect(indexedItemKeys).toEqual([]);
    host.metadataCache.change(file, cache({ itemKey: "ZZZ99999" }));
    yield* index.whenSettled;
    const indexedItemKeys2 = yield* index.getIndexedItemKeys;
    expect(indexedItemKeys2).toEqual(["ZZZ99999"]);
  }),
);

it.effect(
  "a failed Full Scan settles whenIndexed and permits later updates",
  () =>
    Effect.gen(function* () {
      const recursive: Record<string, unknown> = {};
      recursive["self"] = recursive;
      const host = createNoteHost({
        "paper.md": cache({ itemKey: "ABCD2345", properties: { recursive } }),
      });
      const index = yield* noteIndexOf(host);
      startup(host);
      yield* index.whenIndexed;
      host.metadataCache.change(
        host.vault.files.get("paper.md")!,
        cache({ itemKey: "ZZZ99999" }),
      );
      yield* index.whenSettled;
      const indexedItemKeys = yield* index.getIndexedItemKeys;
      expect(indexedItemKeys).toEqual(["ZZZ99999"]);
    }),
);

it.effect(
  "applies a burst of published metadata and vault events in arrival order",
  () =>
    Effect.gen(function* () {
      const host = createNoteHost(
        { "paper.md": cache({}) },
        { enabledAtRuntime: true },
      );
      const index = yield* noteIndexOf(host);
      yield* index.whenIndexed;
      const changes = yield* Queue.unbounded<NoteIndexChange>();
      yield* Stream.runForEach(index.changes, (change) =>
        Queue.offer(changes, change),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const file = host.vault.files.get("paper.md")!;
      host.metadataCache.change(file, cache({ itemKey: "ABCD2345" }));
      host.vault.deleteFile("paper.md");
      host.metadataCache.change(file, cache({ itemKey: "ZZZ99999" }));
      yield* index.whenSettled;
      const indexedItemKeys = yield* index.getIndexedItemKeys;
      expect(indexedItemKeys).toEqual(["ZZZ99999"]);
      const received: NoteIndexChange[] = [];
      for (let i = 0; i < 5; i++) {
        const item = yield* Queue.take(changes);
        received.push(item);
      }
      expect(received.map((change) => change.type)).toEqual([
        "changed",
        "frontmatter-changed",
        "changed",
        "changed",
        "frontmatter-changed",
      ]);
    }),
);

it.effect(
  "the built runtime exposes the first scan when layout and cache are ready",
  () =>
    Effect.gen(function* () {
      const host = createNoteHost(
        { "paper.md": cache({ itemKey: "ABCD2345" }) },
        { enabledAtRuntime: true },
      );
      const stack = yield* Effect.acquireDisposable(
        Effect.promise(async () => new AsyncDisposableStack()),
      );
      const runtime = buildRuntime(noteIndexOver(host), stack);
      yield* Effect.promise(() => runtime.context());
      const index = runtime.runSync(NoteIndex);
      const notesByItemKey = yield* index.getNotesByItemKey("ABCD2345");
      expect(notesByItemKey).toEqual([host.vault.files.get("paper.md")!]);
    }),
);

it.effect(
  "cold acquisition registers listeners before layout and whenIndexed waits for the clean cache",
  () =>
    Effect.gen(function* () {
      const host = createNoteHost({
        "paper.md": cache({ itemKey: "ABCD2345" }),
      });
      const index = yield* noteIndexOf(host);
      const pending = yield* index.whenIndexed.pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      expect(pending.pollUnsafe()).toBeUndefined();
      host.workspace.layoutReady();
      expect(pending.pollUnsafe()).toBeUndefined();
      host.metadataCache.resolve();
      yield* Fiber.join(pending);
      const notesByItemKey = yield* index.getNotesByItemKey("ABCD2345");
      expect(notesByItemKey).toEqual([host.vault.files.get("paper.md")!]);
    }),
);

it.effect("whenSettled waits for queued renames to restore their keys", () =>
  Effect.gen(function* () {
    const host = createNoteHost(
      {
        "first.md": cache({ itemKey: "ABCD2345" }),
        "second.md": cache({ itemKey: "ZZZ99999" }),
      },
      { enabledAtRuntime: true },
    );
    const index = yield* noteIndexOf(host);
    yield* index.whenSettled;
    host.vault.renameFile("first.md", "first.txt");
    host.vault.renameFile("second.md", "second.txt");
    const indexedItemKeys = yield* index.getIndexedItemKeys;
    expect(indexedItemKeys).toEqual([]);
    host.vault.renameFile("first.txt", "first.md");
    host.vault.renameFile("second.txt", "second.md");
    yield* index.whenSettled;
    const indexedItemKeys2 = yield* index.getIndexedItemKeys;
    expect(indexedItemKeys2).toEqual(["ABCD2345", "ZZZ99999"]);
  }),
);

it.effect(
  "scope close settles a pending rename and its whenSettled caller",
  () =>
    Effect.gen(function* () {
      const host = createNoteHost(
        { "paper.txt": cache({ itemKey: "ABCD2345" }) },
        { enabledAtRuntime: true },
      );
      const scope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
        Scope.close(scope, Exit.void),
      );
      const context = yield* Layer.buildWithScope(noteIndexOver(host), scope);
      const index = Context.get(context, NoteIndex);
      host.vault.renameFile("paper.txt", "paper.md");
      const pending = yield* index.whenSettled.pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      expect(pending.pollUnsafe()).toBeUndefined();
      yield* Scope.close(scope, Exit.void);
      yield* Fiber.join(pending);
      yield* index.whenSettled;
      const indexedItemKeys = yield* index.getIndexedItemKeys;
      expect(indexedItemKeys).toEqual([]);
    }),
);

it.effect("scope close stops metadata and vault updates", () =>
  Effect.gen(function* () {
    const host = createNoteHost(
      { "paper.md": cache({ itemKey: "ABCD2345" }) },
      { enabledAtRuntime: true },
    );
    const scope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
      Scope.close(scope, Exit.void),
    );
    const context = yield* Layer.buildWithScope(noteIndexOver(host), scope);
    const index = Context.get(context, NoteIndex);
    yield* index.whenIndexed;
    const file = host.vault.files.get("paper.md")!;
    const notesByItemKey = yield* index.getNotesByItemKey("ABCD2345");
    expect(notesByItemKey).toEqual([file]);
    yield* Scope.close(scope, Exit.void);
    host.metadataCache.change(file, cache({ itemKey: "ZZZ99999" }));
    host.vault.deleteFile("paper.md");
    const notesByItemKey2 = yield* index.getNotesByItemKey("ABCD2345");
    expect(notesByItemKey2).toEqual([file]);
    const notesByItemKey3 = yield* index.getNotesByItemKey("ZZZ99999");
    expect(notesByItemKey3).toEqual([]);
  }),
);

it.effect(
  "changes reports each edit after the consumer attaches, in order",
  () =>
    Effect.gen(function* () {
      const host = createNoteHost(
        { "paper.md": cache({}) },
        { enabledAtRuntime: true },
      );
      const index = yield* noteIndexOf(host);
      yield* index.whenIndexed;
      const changes = yield* Queue.unbounded<NoteIndexChange>();
      yield* Stream.runForEach(index.changes, (change) =>
        Queue.offer(changes, change),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const file = host.vault.files.get("paper.md")!;
      host.metadataCache.change(file, cache({ itemKey: "ABCD2345" }));
      const item = yield* Queue.take(changes);
      expect(item).toEqual({ type: "changed", file });
      const item2 = yield* Queue.take(changes);
      expect(item2).toEqual({
        type: "frontmatter-changed",
        file,
      });
      host.vault.deleteFile("paper.md");
      const item3 = yield* Queue.take(changes);
      expect(item3).toEqual({ type: "changed", file });
      const indexedItemKeys = yield* index.getIndexedItemKeys;
      expect(indexedItemKeys).toEqual([]);
    }),
);

it.effect.each(["layout", "clean-cache"] as const)(
  "scope close settles indexing and stops a late %s callback",
  (phase) =>
    Effect.gen(function* () {
      const host = createNoteHost({
        "paper.md": cache({ itemKey: "ABCD2345" }),
      });
      const scope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
        Scope.close(scope, Exit.void),
      );
      const context = yield* Layer.buildWithScope(noteIndexOver(host), scope);
      const index = Context.get(context, NoteIndex);
      const pending = yield* index.whenIndexed.pipe(Effect.forkChild);
      if (phase !== "layout") host.workspace.layoutReady();
      yield* Scope.close(scope, Exit.void);
      yield* Fiber.join(pending);
      startup(host);
      const indexedItemKeys = yield* index.getIndexedItemKeys;
      expect(indexedItemKeys).toEqual([]);
    }),
);

it.effect(
  "serves an edge above it on the startup stack until that edge's teardown ends",
  () =>
    Effect.gen(function* () {
      const host = createNoteHost(
        { "paper.md": cache({ itemKey: "ABCD2345" }) },
        { enabledAtRuntime: true },
      );
      const stack = new AsyncDisposableStack();
      const index = buildNoteIndex(host, stack);
      yield* index.whenIndexed;
      const file = host.vault.files.get("paper.md")!;
      const finish = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      stack.defer(async () => {
        started.resolve();
        await finish.promise;
      });

      const disposed = stack.disposeAsync();
      yield* Effect.promise(() => started.promise);
      host.metadataCache.change(file, cache({ itemKey: "ZZZ99999" }));
      yield* index.whenSettled;
      const notesByItemKey = yield* index.getNotesByItemKey("ZZZ99999");
      expect(notesByItemKey).toEqual([file]);

      finish.resolve();
      yield* Effect.promise(() => disposed);
      host.metadataCache.change(file, cache({ itemKey: "QQQ77777" }));
      const notesByItemKey2 = yield* index.getNotesByItemKey("QQQ77777");
      expect(notesByItemKey2).toEqual([]);
      const notesByItemKey3 = yield* index.getNotesByItemKey("ZZZ99999");
      expect(notesByItemKey3).toEqual([file]);
    }),
);
