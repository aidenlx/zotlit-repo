import { expect, it } from "@effect/vitest";
import { Effect, Layer, Stream, SubscriptionRef } from "effect";

import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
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
import { searchGuidance } from "./guidance.ts";
import { bindItemLookup } from "./handle.ts";
import { SearchComponent } from "./search-component.ts";
import type { SearchComponentMissing, SearchState } from "./search-state.ts";
import type { SearchHit } from "./service.ts";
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

it.effect(
  "reads the whole Item of a search row by its Indexed Key, and answers null for a key that Zotero does not have",
  () =>
    Effect.promise(async () => {
      await using stack = new AsyncDisposableStack();
      const lookup = await buildItemLookup(
        inProcessClient(layerRcRef(memoryOpener(() => SEED).open)),
        [{ selector: { type: "personal" }, libraryID: 1, name: null }],
        stack,
      );
      const [hit] = await lookup.search("Alpha");
      expect(hit!.item).not.toHaveProperty("dateAdded");

      const item = await lookup.item(hit!.item.indexedKey);

      expect(item).toMatchObject({
        indexedKey: "ALPHA222",
        fields: { itemType: "journalArticle", title: "Alpha" },
      });
      expect(item).toHaveProperty("dateAdded");
      expect(await lookup.item("NONE2222")).toBeNull();
    }),
);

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
  "tells an open dialog when the search component arrives, so it leaves the guidance and finds the paper with no keystroke",
  () =>
    Effect.promise(async () => {
      await using stack = new AsyncDisposableStack();
      const missing = Effect.runSync(
        SubscriptionRef.make<SearchComponentMissing | null>({
          component: "search-tokenizer",
          cause: { kind: "pack-absent" },
        }),
      );
      const runtime = buildRuntime(
        layerTestItemLookup(
          layerZoteroReads(
            inProcessClient(layerRcRef(memoryOpener(() => SEED).open)),
          ),
          Layer.mock(LibraryScope, {
            current: Effect.succeed(
              scopeState([
                { selector: { type: "personal" }, libraryID: 1, name: null },
              ]).current,
            ),
            changes: Stream.never,
          }),
          {
            component: Layer.succeed(
              SearchComponent,
              SearchComponent.of({
                missing: SubscriptionRef.get(missing),
                changes: SubscriptionRef.changes(missing),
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
      const changed = Promise.withResolvers<void>();
      using session = lookup.openSession({
        onStateChange: () => changed.resolve(),
      });
      expect(await session.search("Alpha")).toEqual([]);
      expect(searchGuidance(session.state())?.text).toBe(
        m.item_search_component_missing(),
      );

      Effect.runSync(SubscriptionRef.set(missing, null));
      await changed.promise;

      expect(searchGuidance(session.state())).toBeNull();
      expect(keysOf(await session.search("Alpha"))).toEqual(["ALPHA222"]);
    }),
);

it.effect(
  "tells a session each change of the state of search while it shows no rows, and once it shows rows each change of the state's kind, such as the end of a background update",
  () =>
    Effect.promise(async () => {
      const states = testEvent<SearchState>();
      const answer: { hits: SearchHit[] } = { hits: [] };
      const lookup = bindItemLookup(
        { runSync: Effect.runSync, runPromiseExit: Effect.runPromiseExit },
        ItemLookup.of({
          search: () => Effect.succeed([]),
          item: () => Effect.succeed(null),
          openSession: Effect.succeed({
            search: () => Effect.sync(() => answer.hits),
          }),
          state: Effect.succeed({ _tag: "Building", done: 3, total: 7 }),
          stateChanges: Stream.concat(
            Stream.succeed<SearchState>({
              _tag: "Building",
              done: 3,
              total: 7,
            }),
            states.stream,
          ),
          open: () => Effect.void,
        }),
      );
      const changed: string[] = [];
      using session = lookup.openSession({
        onStateChange: () => changed.push("changed"),
      });
      await states.whenSubscribers((count) => count === 1);

      states.emit({ _tag: "Building", done: 5, total: 7 });
      expect(changed).toEqual([]);

      expect(await session.search("Alpha")).toEqual([]);
      states.emit({ _tag: "Building", done: 6, total: 7 });
      expect(changed).toEqual(["changed"]);

      answer.hits = [{ item: { indexedKey: "ALPHA222" } } as SearchHit];
      expect(await session.search("Alpha")).toHaveLength(1);
      states.emit({ _tag: "Building", done: 7, total: 7 });
      expect(changed).toEqual(["changed"]);
      states.emit({ _tag: "Ready", updating: true });
      states.emit({ _tag: "Ready", updating: false });
      expect(changed).toEqual(["changed", "changed", "changed"]);
    }),
);
