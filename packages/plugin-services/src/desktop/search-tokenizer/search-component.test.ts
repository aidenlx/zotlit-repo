import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { describe } from "vitest";

import { USER_LIBRARY_ID } from "@zotlit/db";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { SEED } from "@zotlit/zotero-reads/__fixtures__/reads-seed.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { SearchIndexIncomplete } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { layerSearchComponent } from "./search-component.ts";
import { SearchTokenizer } from "./service.ts";

import {
  layerLibraryScopeOf,
  layerTestItemLookup,
  scopeState,
} from "#obsidian/item-lookup/__fixtures__.ts";
import { searchNoticeSentence } from "#obsidian/item-lookup/guidance.ts";
import { ItemLookup } from "#obsidian/item-lookup/service.ts";

const NOT_COMPLETE = "The search index is not complete: disk I/O error";

const lookupWith = Effect.fnUntraced(function* (
  status: PackBinaryStatus,
  incomplete = false,
) {
  const client = Effect.map(
    inProcessClient(layerRcRef(memoryOpener(() => SEED).open)),
    (inner): ZoteroReadsClient =>
      incomplete
        ? {
            ...inner,
            SearchItems: (() =>
              Effect.fail(
                new SearchIndexIncomplete({ message: NOT_COMPLETE }),
              )) as unknown as ZoteroReadsClient["SearchItems"],
          }
        : inner,
  );
  const tokenizer = stubService<SearchTokenizer["Service"]>("SearchTokenizer", {
    current: Effect.succeed(status),
    check: Effect.succeed(status),
    changes: Stream.never,
  });
  const context = yield* Layer.build(
    layerTestItemLookup(
      layerZoteroReads(client),
      layerLibraryScopeOf(
        yield* SubscriptionRef.make(
          scopeState([
            {
              selector: { type: "personal" },
              libraryID: USER_LIBRARY_ID,
              name: null,
            },
          ]),
        ),
      ),
      {
        component: layerSearchComponent.pipe(
          Layer.provide(Layer.succeed(SearchTokenizer, tokenizer)),
        ),
      },
    ),
  );
  return Context.get(context, ItemLookup);
});

const shownFor = (status: PackBinaryStatus, incomplete = false) =>
  Effect.scoped(
    Effect.gen(function* () {
      const lookup = yield* lookupWith(status, incomplete);
      const session = yield* lookup.openSession;
      const hits = yield* session.search("Main Study");
      const notice = yield* session.missingComponent;
      return {
        hits: hits.map((hit) => hit.item.key),
        sentence: notice && searchNoticeSentence(notice),
        opens: notice !== null && "open" in notice && notice.open !== undefined,
      };
    }),
  );

describe("item search over the local Zotero database", () => {
  it.effect.each<[string, PackBinaryStatus, () => string]>([
    [
      "no pack",
      { kind: "pack-absent" },
      () => m.item_search_component_missing(),
    ],
    [
      "an earlier pack",
      { kind: "pack-outdated" },
      () => m.settings_resource_pack_status_pack_outdated(),
    ],
    [
      "a pack newer than ZotLit reads",
      { kind: "plugin-outdated" },
      () => m.settings_resource_pack_status_plugin_outdated(),
    ],
    [
      "a damaged pack",
      { kind: "pack-damaged" },
      () => m.settings_resource_pack_status_damaged(),
    ],
    [
      "a load that the system refused",
      {
        kind: "failed",
        detail: m.settings_search_tokenizer_refused({
          error: "library load disallowed by system policy",
        }),
      },
      () => m.item_search_component_failed(),
    ],
    [
      "a platform with no entry in the pack",
      {
        kind: "failed",
        detail: m.settings_search_tokenizer_unsupported({
          platform: "Linux riscv64",
        }),
      },
      () => m.item_search_component_failed(),
    ],
  ])(
    "lists no items and shows the guidance sentence for %s",
    ([, status, sentence]) =>
      Effect.gen(function* () {
        expect(yield* shownFor(status)).toEqual({
          hits: [],
          sentence: sentence(),
          opens: true,
        });
      }),
  );

  it.effect(
    "lists no items and names the Search index row while the search index is not complete",
    () =>
      Effect.gen(function* () {
        expect(
          yield* shownFor({ kind: "ready", version: "1.4.0" }, true),
        ).toEqual({
          hits: [],
          sentence: m.item_search_index_incomplete_row(),
          opens: true,
        });
      }),
  );

  it.effect("lists the items when the search component is ready", () =>
    Effect.gen(function* () {
      const shown = yield* shownFor({ kind: "ready", version: "1.4.0" });
      expect(shown.hits).toContain("MAIN2345");
      expect(shown.sentence).toBeNull();
    }),
  );
});
