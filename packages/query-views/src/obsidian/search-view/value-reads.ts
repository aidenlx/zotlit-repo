import type { ValuePlace } from "#core/search-input/caret.ts";
import type { ValuesAsk, ValuesRead } from "#core/search-input/values-read.ts";
import type { SearchCompletion } from "#obsidian/search-input/use-completion.ts";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { latestSlot } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import { nextRead, readsPlace } from "#core/search-input/values-read.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

export interface ValueReads extends Omit<SearchCompletion, "app">, Disposable {
  /** The library changed: the next question reads again. */
  again(): void;
}

/** Reads the values that the popup of the search field offers. The newest question ends the one before it. */
export function makeValueReads(
  registry: ViewRegistryHandle,
  tasks: ViewRunner,
  {
    asks,
    pages,
  }: {
    readonly asks: (
      search: string | null,
    ) => Pick<ValuesAsk, "searchKinds" | "cloudPages">;
    readonly pages: Atom.Atom<unknown>;
  },
): ValueReads {
  const read = Atom.make<ValuesRead | null>(null);
  const askAgainInOpenPopup = () => {
    const now = registry.get(read);
    if (now !== null) registry.set(read, { ...now });
  };
  const releases = [
    registry.mount(read),
    registry.subscribe(pages, askAgainInOpenPopup),
  ];
  const slot = latestSlot(tasks.run);
  let libraryChanged = false;

  return {
    read,
    ask(place: ValuePlace) {
      const now = registry.get(read);
      const next = nextRead(
        libraryChanged ? null : now,
        place,
        asks(place.rest),
      );
      if (next === null) return;
      libraryChanged = false;
      registry.set(read, {
        ask: next,
        values: now && readsPlace(now, place) ? now.values : null,
        reading: true,
      });
      slot.run(
        Effect.flatMap(QueryService, (query) => query.searchValues(next)).pipe(
          Effect.catch((error) =>
            Effect.logWarning("The Search View could not read values").pipe(
              Effect.annotateLogs({ error }),
              Effect.as({ kind: "failed" as const }),
            ),
          ),
          Effect.flatMap((reply) =>
            Effect.sync(() => {
              registry.set(read, {
                ask: next,
                values: reply?.kind === "result" ? reply.values : "failed",
                reading: false,
              });
            }),
          ),
          withLogCategory("search-view"),
        ),
      );
    },
    again() {
      libraryChanged = true;
    },
    [Symbol.dispose]() {
      slot.interrupt();
      for (const release of releases) release();
    },
  };
}
