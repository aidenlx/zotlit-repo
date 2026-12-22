import { Effect } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";

import { whenAtom } from "#__fixtures__/atoms.ts";
import { makeExplorerHost } from "#__fixtures__/data-explorer.ts";
import { recentItemsAtom } from "#obsidian/editor/item-choice.ts";

it("releases the recent Item read with its last subscriber", async () => {
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const recent = Effect.sync(started.resolve).pipe(
    Effect.andThen(Effect.never),
    Effect.onInterrupt(() => Effect.sync(stopped.resolve)),
  );
  const host = await makeExplorerHost({ recent: () => recent });
  try {
    const release = host.registry.mount(recentItemsAtom);
    await started.promise;
    release();
    await stopped.promise;
  } finally {
    await host.close();
  }
});

it("maps a recent Item to its library key and display title", async () => {
  const recent = Effect.succeed([
    stubService<SearchHit>("SearchHit", {
      item: stubService<SearchHit["item"]>("Item", {
        key: "PAPER234",
        indexedKey: "PAPER234g42",
        creators: [],
        primaryCreatorType: null,
        fields: { itemType: "book", title: "Recent paper" },
      }),
    }),
  ]);
  const host = await makeExplorerHost({ recent: () => recent });
  try {
    await whenAtom(host.registry, recentItemsAtom, AsyncResult.isSuccess);
    expect(host.registry.get(recentItemsAtom)).toMatchObject({
      value: [{ id: "PAPER234g42", title: "Recent paper" }],
    });
  } finally {
    await host.close();
  }
});
