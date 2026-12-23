import type { ValuePlace } from "#core/search-input/caret.ts";
import type { ValuesRead } from "#core/search-input/values.ts";
import type { SearchCompletion } from "#obsidian/search-input/use-completion.ts";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

import type { SearchKind } from "@zotlit/item-query";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { latestSlot } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import { nextRead, readsPlace } from "#core/search-input/values.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

export interface ValueReads extends SearchCompletion, Disposable {
  /** The library changed: the next question reads again. */
  again(): void;
}

/** Reads the values that the popup of the search field offers. The newest question ends the one before it. */
export function makeValueReads(
  registry: ViewRegistryHandle,
  tasks: ViewRunner,
  searchKinds: () => readonly SearchKind[],
): ValueReads {
  const read = Atom.make<ValuesRead | null>(null);
  const release = registry.mount(read);
  const slot = latestSlot(tasks.run);
  let old = false;

  return {
    read,
    ask(place: ValuePlace) {
      const now = registry.get(read);
      const next = nextRead(old ? null : now, place, searchKinds());
      if (next === null) return;
      old = false;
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
              if (reply === null) return;
              registry.set(read, {
                ask: next,
                values: reply.kind === "failed" ? "failed" : reply.values,
                reading: false,
              });
            }),
          ),
          withLogCategory("search-view"),
        ),
      );
    },
    again() {
      old = true;
    },
    [Symbol.dispose]() {
      slot.interrupt();
      release();
    },
  };
}
