import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  createCitationIndexHarness,
  MemoryStore,
} from "#__fixtures__/citation-index/test-harness.ts";

it.effect(
  "restores scans and settings before acquisition, with backfill still pending",
  () =>
    Effect.promise(async () => {
      const store = new MemoryStore();
      await using seed = await createCitationIndexHarness(
        { "draft.md": "@doe2024" },
        { store, notes: false },
      );
      await seed.index.bridge.runPromise(seed.index.getFileScan(seed.draft));
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      await using h = await createCitationIndexHarness(
        { "draft.md": "@doe2024" },
        {
          notes: false,
          awaitReady: false,
          settings: {
            "citation.pandoc-citations": false,
            "citation.annotation-citations": false,
          },
          openStore: async () => {
            entered.resolve();
            await release.promise;
            return store;
          },
        },
      );
      await entered.promise;
      let acquired = false;
      const ready = h.ready.then(() => {
        acquired = true;
      });
      expect(acquired).toBe(false);
      release.resolve();
      await ready;
      expect(h.index.bridge.runSync(h.index.citationKeys())).toEqual([
        "doe2024",
      ]);
      expect(h.index.bridge.runSync(h.index.syntaxes())).toEqual({
        citekey: "excluded",
        wikilink: "excluded",
        annotation: "excluded",
      });
      expect(h.index.bridge.runSync(h.index.current).backfilled).toBe(false);
      expect(h.vault.reads).toEqual([]);
    }),
);

it.effect(
  "starts while the store stalls, then restores, writes the edited scan and drops the deleted note",
  () =>
    Effect.gen(function* () {
      const context = yield* Effect.context<never>();
      const store = new MemoryStore();
      const documents = { "draft.md": "@doe2024", "gone.md": "@roe2020" };
      yield* Effect.promise(async () => {
        await using seed = await createCitationIndexHarness(documents, {
          store,
          notes: false,
        });
        await seed.index.bridge.runPromise(seed.index.getFileScan(seed.draft));
        await seed.index.bridge.runPromise(
          seed.index.getFileScan(seed.metadataCache.files.get("gone.md")!),
        );
      });
      const release = Promise.withResolvers<void>();
      const written = Promise.withResolvers<void>();
      const put = store.put.bind(store);
      store.put = async (record) => {
        await put(record);
        if (record.path === "draft.md") written.resolve();
      };
      const h = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          createCitationIndexHarness(
            { ...documents, "draft.md": "@smith2021" },
            {
              context,
              notes: false,
              awaitReady: false,
              openStore: async () => {
                await release.promise;
                return store;
              },
            },
          ),
        ),
      );
      yield* Effect.promise(() => h.runtime.context());
      h.vault.deleteFile(h.metadataCache.files.get("gone.md")!);
      release.resolve();
      yield* Effect.promise(() => h.ready);
      yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.getFileScan(h.draft)),
      );
      yield* Effect.promise(() => written.promise);
      expect(JSON.stringify(store.records.get("draft.md"))).toContain(
        "smith2021",
      );
      expect(store.records.has("gone.md")).toBe(false);
      expect(h.index.bridge.runSync(h.index.citationKeys())).toEqual([
        "smith2021",
      ]);
    }),
);
