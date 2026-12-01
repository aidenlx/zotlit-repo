import { expect, it } from "@effect/vitest";
import { Effect, Queue, Stream, SubscriptionRef } from "effect";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SearchTarget } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import type { SearchState } from "@zotlit/plugin-services/obsidian/item-lookup/search-state.ts";
import type {
  SearchHit,
  ItemLookup,
} from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";

import { openWorkbenchSearch } from "./item-choice.ts";

const fixture = Effect.fnUntraced(function* (initial: SearchState) {
  const state = yield* SubscriptionRef.make(initial);
  const targets: SearchTarget[] = [];
  const hit = stubService<SearchHit>("SearchHit", {
    item: stubService<SearchHit["item"]>("Item", {
      key: "PAPER234",
      indexedKey: "PAPER234",
      creators: [],
      primaryCreatorType: null,
      fields: { itemType: "book", title: "First paper" },
    }),
  });
  const search = yield* openWorkbenchSearch(
    stubService<ItemLookup["Service"]>("ItemLookup", {
      state: SubscriptionRef.get(state),
      stateChanges: SubscriptionRef.changes(state),
      open: (target) =>
        Effect.sync(() => {
          targets.push(target);
        }),
      openSession: Effect.succeed({
        search: () =>
          Effect.map(SubscriptionRef.get(state), (s) =>
            s._tag === "Ready" ? [hit] : [],
          ),
      }),
    }),
  );
  return { search, state, targets };
});

it.effect(
  "shows the incomplete-index reason and opens the Search index row when selected",
  () =>
    Effect.gen(function* () {
      const { search, targets } = yield* fixture({
        _tag: "Incomplete",
        problem: "disk I/O error",
      });
      const items = yield* search.items("Engelbart");
      expect(items).toMatchObject([
        {
          id: "search-notice",
          label: m.item_search_index_incomplete_row(),
          hint: m.item_search_component_open_settings(),
          inert: false,
        },
      ]);
      const pickResult = yield* search.pick("search-notice");
      expect(pickResult).toBeNull();
      expect(targets).toEqual([
        { kind: "setting", row: "settings_search_index" },
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "offers progress as an inert row, then reruns the same query when the index is ready",
  () =>
    Effect.gen(function* () {
      const { search, state } = yield* fixture({
        _tag: "Building",
        done: 120,
        total: 7000,
      });
      const items = yield* search.items("Engelbart");
      expect(items).toMatchObject([
        {
          id: "search-notice",
          label: m.item_search_index_building({ done: 120, total: 7000 }),
          inert: true,
        },
      ]);
      const answers = yield* Queue.unbounded<readonly { id: string }[]>();
      yield* Stream.runForEach(search.refresh, () =>
        search
          .items("Engelbart")
          .pipe(Effect.flatMap((rows) => Queue.offer(answers, rows))),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      yield* SubscriptionRef.set(state, { _tag: "Ready", updating: false });
      const item = yield* Queue.take(answers);
      expect(item).toMatchObject([{ id: "PAPER234" }]);
    }).pipe(Effect.scoped),
);

it.effect(
  "refreshes the missing-pack result through an empty idle answer to the ready paper",
  () =>
    Effect.gen(function* () {
      const { search, state } = yield* fixture({
        _tag: "ComponentMissing",
        component: "search-tokenizer",
        cause: { kind: "pack-absent" },
      });
      const items = yield* search.items("流域");
      expect(items).toMatchObject([
        { id: "search-notice", label: m.item_search_component_missing() },
      ]);
      const answers = yield* Queue.unbounded<readonly { id: string }[]>();
      yield* Stream.runForEach(search.refresh, () =>
        search
          .items("流域")
          .pipe(Effect.flatMap((rows) => Queue.offer(answers, rows))),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      yield* SubscriptionRef.set(state, { _tag: "Idle" });
      const item = yield* Queue.take(answers);
      expect(item).toEqual([]);
      yield* SubscriptionRef.set(state, { _tag: "Ready", updating: false });
      const readyRows = yield* Queue.take(answers);
      expect(readyRows).toMatchObject([{ id: "PAPER234" }]);
      const pickResult = yield* search.pick("PAPER234");
      expect(pickResult).toMatchObject({
        id: "PAPER234",
        title: "First paper",
      });
    }).pipe(Effect.scoped),
);
