import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, SubscriptionRef } from "effect";
import { describe } from "vitest";

import { USER_LIBRARY_ID } from "@zotlit/db";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { SEED } from "@zotlit/zotero-reads/__fixtures__/reads-seed.ts";
import { overridingClient } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { SearchIndexIncomplete } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { layerSearchComponent } from "./search-component.ts";
import type { SearchTokenizerStatus } from "./service.ts";
import { SearchTokenizer } from "./service.ts";

import {
  layerLibraryScopeOf,
  layerTestItemLookup,
  scopeState,
} from "#obsidian/item-lookup/__fixtures__/item-lookup.ts";
import { searchGuidance } from "#obsidian/item-lookup/guidance.ts";
import { ItemLookup } from "#obsidian/item-lookup/service.ts";

const READY: SearchTokenizerStatus = {
  kind: "ready",
  file: { library: "/zotlit/bin/tokenizer.dylib", version: 1 },
};

const NOT_COMPLETE = "The search index is not complete: disk I/O error";

const lookupWith = Effect.fnUntraced(function* (
  status: SearchTokenizerStatus,
  incomplete = false,
) {
  const client = Effect.map(
    inProcessClient(layerRcRef(memoryOpener(() => SEED).open)),
    (inner): ZoteroReadsClient =>
      incomplete
        ? overridingClient(inner, {
            SearchItems: () =>
              Effect.fail(
                SearchIndexIncomplete.make({ message: NOT_COMPLETE }),
              ),
            SearchIndexStatus: () =>
              Effect.succeed({
                _tag: "Incomplete",
                problem: "disk I/O error",
              }),
          })
        : inner,
  );
  const layerZoteroReadsResult = layerZoteroReads(client);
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
        component: layerSearchComponent.pipe(
          Layer.provide(
            Layer.mock(SearchTokenizer, { status: Effect.succeed(status) }),
          ),
        ),
      },
    ),
  );
  return Context.get(context, ItemLookup);
});

const shownFor = (status: SearchTokenizerStatus, incomplete = false) =>
  Effect.scoped(
    Effect.gen(function* () {
      const lookup = yield* lookupWith(status, incomplete);
      const session = yield* lookup.openSession;
      const hits = yield* session.search("Main Study");
      const state = yield* lookup.state;
      const guidance = searchGuidance(state);
      return {
        hits: hits.map((hit) => hit.item.key),
        guided: guidance !== null,
        opens: guidance?.action?.target.kind ?? null,
      };
    }),
  );

describe("item search over the local Zotero database", () => {
  it.effect.each<[string, SearchTokenizerStatus, string]>([
    [
      "a load that the system refused",
      { kind: "failed", detail: "library load disallowed by system policy" },
      "setting",
    ],
    [
      "a platform that this version of ZotLit has no entry for",
      { kind: "unsupported-platform", platform: "Linux riscv64" },
      "plugin-page",
    ],
  ])(
    "lists no items and opens the place that repairs %s",
    ([, status, opens]) =>
      Effect.gen(function* () {
        const shown = yield* shownFor(status);
        expect(shown).toEqual({ hits: [], guided: true, opens });
      }),
  );

  it.effect(
    "lists no items and names the Search index row while the search index is not complete",
    () =>
      Effect.gen(function* () {
        const shown = yield* shownFor(READY, true);
        expect(shown).toEqual({ hits: [], guided: true, opens: "setting" });
      }),
  );

  it.effect("lists the items when the search component is ready", () =>
    Effect.gen(function* () {
      const shown = yield* shownFor(READY);
      expect(shown.hits).toContain("MAIN2345");
      expect(shown.guided).toBe(false);
    }),
  );
});
