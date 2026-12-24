import type { CitationPlaces } from "#core/search-view/citation-lines.ts";
import type { Shown } from "#core/search-view/model.ts";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { latestSlot } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { failureFacts } from "@zotlit/shared/log-text";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { CitationPair } from "@zotlit/zotero-reads/contract/rpc.ts";

import { pairsOf } from "#core/search-view/citation-lines.ts";
import { asksAgain, shownIndexes } from "#core/search-view/presentation.ts";

export interface CitationReads extends Disposable {
  readonly places: Atom.Atom<CitationPlaces>;
  /** Reads the places that it does not have yet. `again` reads all places, unless ZotLit still reads PDFs: then the view asks again each second. */
  read(shown: Shown, { again }: { readonly again: boolean }): void;
  clear(): void;
}

const NO_PLACES: CitationPlaces = new Map();

const placesFor = Effect.fn("SearchView.citationPlaces")(function* (
  pairs: readonly CitationPair[],
) {
  const { reads } = yield* ZoteroReads;
  const scope = yield* (yield* LibraryScope).effective;
  return yield* reads.CitationPlaces({ scope, pairs });
});

export function makeCitationReads(
  registry: ViewRegistryHandle,
  tasks: Pick<ViewRunner, "run">,
): CitationReads {
  const places = Atom.make<CitationPlaces>(NO_PLACES);
  const release = registry.mount(places);
  const reading = latestSlot(tasks.run);

  return {
    places,
    read(shown, { again }) {
      reading.interrupt();
      const known = registry.get(places);
      const pairs = pairsOf(shown);
      registry.set(
        places,
        new Map(known.entries().filter(([id]) => pairs.has(id))),
      );
      const readAll = again && !asksAgain(shownIndexes(shown));
      const asked = [...pairs].filter(([id]) => readAll || !known.has(id));
      if (asked.length === 0) return;
      reading.run(
        placesFor(asked.map(([, pair]) => pair)).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "The places of the citations could not be read",
            ).pipe(
              Effect.annotateLogs({ failure: failureFacts(error) }),
              Effect.as([]),
            ),
          ),
          Effect.flatMap((found) =>
            Effect.sync(() =>
              registry.update(
                places,
                (now) =>
                  new Map([
                    ...now,
                    ...asked.map(([id], at) => {
                      const place = found[at];
                      return [
                        id,
                        place === undefined ? (now.get(id) ?? null) : place,
                      ] as const;
                    }),
                  ]),
              ),
            ),
          ),
          withLogCategory("search-view"),
        ),
      );
    },
    clear() {
      reading.interrupt();
      registry.set(places, NO_PLACES);
    },
    [Symbol.dispose]() {
      reading.interrupt();
      release();
    },
  };
}
