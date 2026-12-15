import type { SearchTarget } from "#obsidian/item-lookup/guidance.ts";
import { it } from "@effect/vitest";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { describe, expect } from "vitest";

import { USER_LIBRARY_ID } from "@zotlit/db";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { makeReadsFacade, unavailable } from "./reads-facade.ts";
import { layerLibrarySourceSearchComponent } from "./search-component.ts";
import type { LibrarySourceView } from "./status.ts";
import { LibrarySource } from "./tag.ts";

import {
  layerLibraryScopeOf,
  layerTestItemLookup,
  scopeState,
} from "#obsidian/item-lookup/__fixtures__.ts";
import { ItemLookup } from "#obsidian/item-lookup/service.ts";
import { packStatusSentence } from "#obsidian/managed-binary/pack-row.ts";
import { searchIndexLine } from "#obsidian/search-index/settings-row.ts";

describe("the search component of the online library", () => {
  it.effect.each<[string, PackBinaryRefusal, string, SearchTarget["kind"]]>([
    [
      "no pack",
      { kind: "pack-absent" },
      m.item_search_component_missing(),
      "pack-page",
    ],
    [
      "a pack too new",
      { kind: "plugin-outdated" },
      m.settings_resource_pack_status_plugin_outdated(),
      "plugin-page",
    ],
  ])(
    "names the pack refusal of a Worker that did not start, through the reads of the online library, with %s",
    ([, refusal, text, kind]) =>
      Effect.gen(function* () {
        const facade = yield* makeReadsFacade();
        yield* facade.absent(unavailable(packStatusSentence(refusal)));
        const view: LibrarySourceView = {
          selected: "web-api",
          status: { kind: "pack", refusal },
          actions: {
            syncNow: false,
            stopSync: false,
            replace: null,
            remove: false,
          },
        };
        const layerZoteroReadsResult = layerZoteroReads(
          Effect.succeed(facade.client),
        );
        const subscriptionRef = yield* SubscriptionRef.make(
          scopeState([
            {
              selector: { type: "personal" },
              libraryID: USER_LIBRARY_ID,
              name: null,
            },
          ]),
        );
        const context = yield* Layer.build(
          layerTestItemLookup(
            layerZoteroReadsResult,
            layerLibraryScopeOf(subscriptionRef),
            {
              component: layerLibrarySourceSearchComponent.pipe(
                Layer.provide(
                  Layer.mock(LibrarySource, {
                    active: "web-api",
                    kinds: ["file", "web-api"],
                    reads: facade.client,
                    view: Effect.succeed(view),
                    viewChanges: Stream.never,
                  }),
                ),
              ),
            },
          ),
        );
        const lookup = Context.get(context, ItemLookup);

        const searchResult = yield* lookup.search("Alpha");
        expect(searchResult).toEqual([]);
        const state = yield* lookup.state;
        expect(state).toEqual({
          _tag: "ComponentMissing",
          component: "sqlite-engine",
          cause: refusal,
        });
        expect(searchIndexLine(state)).toEqual({
          text,
          action: {
            label: m.settings_resource_pack_open(),
            target: { kind },
          },
        });
      }).pipe(Effect.scoped),
  );
});
