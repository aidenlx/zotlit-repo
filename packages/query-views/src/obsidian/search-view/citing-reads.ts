import type { CitingEvent, CitingState } from "#core/search-view/citing.ts";
import type { SearchViewState } from "#core/search-view/model.ts";
import { Duration, Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { latestSlot } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { failureFacts } from "@zotlit/shared/log-text";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import {
  citingStep,
  listOf,
  NO_CITING,
  papersToCount,
  staleLists,
} from "#core/search-view/citing.ts";

const COUNTS_POLL = Duration.seconds(1);

export interface CitingReads extends Disposable {
  readonly state: Atom.Atom<CitingState>;
  /** Opens the citing papers of a paper, or closes them. */
  toggle(paper: string): void;
  /** Reads the citing papers of an open paper again after a failure. */
  retry(paper: string): void;
}

const countsOf = Effect.fn("SearchView.citingPaperCounts")(function* (
  papers: readonly string[],
) {
  const { reads } = yield* ZoteroReads;
  const scope = yield* (yield* LibraryScope).effective;
  return yield* reads.CitingPaperCounts({ scope, papers });
});

const listFor = Effect.fn("SearchView.citingPapers")(function* (paper: string) {
  const { reads } = yield* ZoteroReads;
  const scope = yield* (yield* LibraryScope).effective;
  return yield* reads.CitingPapers({ scope, paper });
});

const orNull = (message: string) =>
  Effect.catch((error: unknown) =>
    Effect.logWarning(message).pipe(
      Effect.annotateLogs({ failure: failureFacts(error) }),
      Effect.as(null),
    ),
  );

/** Reads which papers cite the papers of each answer, after the answer. The counts read again while PDFs wait for their citations. */
export function makeCitingReads(
  registry: ViewRegistryHandle,
  tasks: Pick<ViewRunner, "run">,
  search: Atom.Atom<SearchViewState>,
): CitingReads {
  const state = Atom.make<CitingState>(NO_CITING);
  const release = registry.mount(state);
  const counting = latestSlot(tasks.run);
  const listing = new Map<string, typeof counting>();

  const step = (event: CitingEvent) =>
    registry.set(state, citingStep(registry.get(state), event));

  const readList = (paper: string) => {
    const slot = listing.get(paper) ?? latestSlot(tasks.run);
    listing.set(paper, slot);
    slot.run(
      listFor(paper).pipe(
        orNull("The Search View could not read the citing papers"),
        Effect.flatMap((papers) =>
          Effect.sync(() =>
            step({
              _tag: "Listed",
              paper,
              list:
                papers === null ? { _tag: "Failed" } : { _tag: "Read", papers },
            }),
          ),
        ),
        withLogCategory("search-view"),
      ),
    );
  };

  const readCounts = (papers: readonly string[]) =>
    counting.run(
      Effect.gen(function* () {
        for (let polled = false; ; polled = true) {
          const counts = yield* countsOf(papers).pipe(
            orNull("The Search View could not count the citing papers"),
          );
          if (counts === null) return step({ _tag: "Cleared" });
          step({ _tag: "Counted", papers, counts });
          for (const paper of staleLists(registry.get(state), { polled }))
            readList(paper);
          if (counts.settled) return;
          yield* Effect.sleep(COUNTS_POLL);
        }
      }).pipe(withLogCategory("search-view")),
    );

  let before = registry.get(search);
  const unsubscribe = registry.subscribe(search, (now) => {
    const papers = papersToCount(before, now);
    before = now;
    if (now._tag === "Empty") {
      counting.interrupt();
      step({ _tag: "Cleared" });
    } else if (papers !== null) readCounts(papers);
  });

  const open = (paper: string) => {
    step({ _tag: "Opened", paper });
    readList(paper);
  };

  return {
    state,
    toggle(paper) {
      if (listOf(registry.get(state), paper) === null) return open(paper);
      listing.get(paper)?.interrupt();
      step({ _tag: "Closed", paper });
    },
    retry: open,
    [Symbol.dispose]() {
      unsubscribe();
      counting.interrupt();
      for (const slot of listing.values()) slot.interrupt();
      release();
    },
  };
}
