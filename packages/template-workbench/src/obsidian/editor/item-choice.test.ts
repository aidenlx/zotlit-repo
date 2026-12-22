import { Effect } from "effect";
import { it } from "vitest";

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
