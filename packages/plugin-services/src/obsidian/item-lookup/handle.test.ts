import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Stream } from "effect";

import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import {
  buildItemLookup,
  layerTestItemLookup,
  scopeState,
} from "./__fixtures__.ts";
import { bindItemLookup } from "./handle.ts";
import { SEARCH_INDEX_ROW, SearchComponent } from "./search-component.ts";
import type { IndexBuilding, SearchHit } from "./service.ts";
import { ItemLookup } from "./service.ts";

import { LibraryScope } from "#obsidian/library-scope/service.ts";

const SEED = `
  insert into libraries (libraryID, type, version, clientVersion)
    values (1, 'user', 1, 0);
  insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle');
  insert into fieldsCombined (fieldID, fieldName, custom) values (10, 'title', 0);
  insert into itemDataValues (valueID, value) values (1, 'Alpha');
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    values (1, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ALPHA222');
  insert into itemData (itemID, fieldID, valueID) values (1, 10, 1);
`;

const keysOf = (hits: readonly { item: { indexedKey: string } }[]) =>
  hits.map((hit) => hit.item.indexedKey);

it.effect("answers every search empty after the runtime is disposed", () =>
  Effect.promise(async () => {
    const stack = new AsyncDisposableStack();
    const lookup = await buildItemLookup(
      inProcessClient(layerRcRef(memoryOpener(() => SEED).open)),
      [{ selector: { type: "personal" }, libraryID: 1, name: null }],
      stack,
    );
    using live = lookup.openSession();
    expect(keysOf(await lookup.search("Alpha"))).not.toEqual([]);
    expect(keysOf(await live.search("Alpha"))).not.toEqual([]);

    await stack.disposeAsync();

    expect(await lookup.search("Alpha")).toEqual([]);
    expect(await live.search("Alpha")).toEqual([]);
    using later = lookup.openSession();
    expect(await later.search("Alpha")).toEqual([]);
  }),
);

it.effect(
  "answers which component search needs after searches that ran before any library was ready, when reading the status waits and a later search replaces an earlier one",
  () =>
    Effect.promise(async () => {
      await using stack = new AsyncDisposableStack();
      const statusRead = Deferred.makeUnsafe<void>();
      const reading = Promise.withResolvers<void>();
      const runtime = buildRuntime(
        layerTestItemLookup(
          layerZoteroReads(
            inProcessClient(layerRcRef(memoryOpener(() => SEED).open)),
          ),
          Layer.mock(LibraryScope, {
            current: Effect.succeed(null),
            changes: Stream.make(scopeState(null)),
          }),
          {
            component: Layer.succeed(
              SearchComponent,
              SearchComponent.of({
                missing: Effect.as(
                  Effect.andThen(
                    Effect.sync(() => reading.resolve()),
                    Deferred.await(statusRead),
                  ),
                  {
                    kind: "pack-absent",
                  } as const,
                ),
                indexRow: SEARCH_INDEX_ROW,
              }),
            ),
          },
        ),
        stack,
      );
      await runtime.context();
      const lookup = bindItemLookup(
        effectBridge(runtime),
        runtime.runSync(ItemLookup),
      );
      using session = lookup.openSession();

      const first = session.search("Alph");
      const second = session.search("Alpha");
      await reading.promise;
      Deferred.doneUnsafe(statusRead, Effect.void);
      expect(await first).toEqual([]);
      expect(() => session.missingComponent()).not.toThrow();
      expect(await second).toEqual([]);
      expect(session.missingComponent()).toMatchObject({
        status: { kind: "pack-absent" },
      });
    }),
);

it.effect(
  "tells a session that showed no rows when the search index changes, and stays quiet once the session shows rows",
  () =>
    Effect.promise(async () => {
      const index = testEvent<IndexBuilding | null>();
      const answer: { hits: SearchHit[] } = { hits: [] };
      const lookup = bindItemLookup(
        { runSync: Effect.runSync, runPromiseExit: Effect.runPromiseExit },
        ItemLookup.of({
          search: () => Effect.succeed([]),
          openSession: Effect.succeed({
            search: () => Effect.sync(() => answer.hits),
            missingComponent: Effect.succeed({ done: 3, total: 7 }),
          }),
          indexChanges: Stream.concat(
            Stream.make({ done: 3, total: 7 }),
            index.stream,
          ),
        }),
      );
      const changed: string[] = [];
      using session = lookup.openSession({
        onIndexChange: () => changed.push("changed"),
      });
      await index.whenSubscribers((count) => count === 1);

      index.emit({ done: 5, total: 7 });
      expect(changed).toEqual([]);

      expect(await session.search("Alpha")).toEqual([]);
      expect(session.missingComponent()).toEqual({ done: 3, total: 7 });
      index.emit(null);
      expect(changed).toEqual(["changed"]);

      answer.hits = [{ item: { indexedKey: "ALPHA222" } } as SearchHit];
      expect(await session.search("Alpha")).toHaveLength(1);
      index.emit({ done: 1, total: 7 });
      expect(changed).toEqual(["changed"]);
    }),
);
