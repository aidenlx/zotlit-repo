import type {
  Ask,
  Paper,
  SearchViewEvent,
  SearchViewState,
  Shown,
} from "#core/search-view/model.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";
import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewResult,
} from "#worker/item-query/query-view.ts";
import type { Fiber } from "effect";
import { Duration, Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import { latestSlot } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import {
  annotationKeys,
  hitsRequest,
  moreHitsRequest,
  PAPERS_PAGE,
  papersRequest,
  readAnswer,
  withMoreHits,
  withMorePapers,
} from "#core/search-view/answer.ts";
import {
  askAgain,
  EMPTY,
  isBlank,
  searchViewStep,
  shownOf,
} from "#core/search-view/model.ts";
import { shownIndexes, unitsBuilding } from "#core/search-view/presentation.ts";
import { QueryService } from "#obsidian/item-query/service.ts";
import { diagnostic } from "#worker/item-query/contract.ts";

export type Reading = "loading" | "failed";

/** The reads that extend the shown answer of one Ask: Show more under a paper, and the next page of papers. */
export interface Extending {
  readonly ask: Ask | null;
  readonly hits: ReadonlyMap<string, Reading>;
  readonly papers: Reading | null;
}

export const NO_EXTENDING: Extending = {
  ask: null,
  hits: new Map(),
  papers: null,
};

export const UNITS_POLL = Duration.seconds(1);

export interface SearchRunner extends Disposable {
  readonly state: Atom.Atom<SearchViewState>;
  readonly extending: Atom.Atom<Extending>;
  ask(ask: Ask): void;
  again(): void;
  moreHits(paper: Paper): void;
  morePapers(): void;
}

type Read =
  | {
      readonly kind: "read";
      readonly papers: QueryViewResult;
      readonly hits: QueryViewResult | null;
    }
  | { readonly kind: "failed"; readonly fault: Diagnostic }
  | { readonly kind: "cancelled" };

const run = (request: QueryViewRequest) =>
  Effect.flatMap(QueryService, (query) => query.run(request)).pipe(
    Effect.catch((error) =>
      Effect.logWarning("The Search View could not read the search").pipe(
        Effect.annotateLogs({ error }),
        Effect.as<QueryViewOutcome>({
          kind: "failed",
          diagnostic: diagnostic("database-error", error.message),
        }),
      ),
    ),
  );

const failedOf = (
  outcome: Exclude<QueryViewOutcome, { kind: "result" }>,
): Read =>
  outcome.kind === "failed"
    ? { kind: "failed", fault: outcome.diagnostic }
    : outcome;

/** One answer is two reads, the papers and then the annotations of their shown matches, both before the rows change. */
const answerOf = Effect.fn("SearchView.answer")(function* (
  ask: Ask,
  page: number,
) {
  const papers = yield* run(papersRequest(ask, page));
  if (papers.kind !== "result") return failedOf(papers);
  const keys = annotationKeys(papers.result.rows ?? []);
  if (keys.length === 0)
    return { kind: "read", papers: papers.result, hits: null } satisfies Read;
  const hits = yield* run(hitsRequest(keys));
  if (hits.kind !== "result") return failedOf(hits);
  return {
    kind: "read",
    papers: papers.result,
    hits: hits.result,
  } satisfies Read;
});

const withReading = (
  readings: ReadonlyMap<string, Reading>,
  key: string,
  reading: Reading | null,
) => {
  const next = new Map(readings);
  if (reading === null) next.delete(key);
  else next.set(key, reading);
  return next;
};

/**
 * Runs the reads of a Search View and keeps its state. A new Ask interrupts the
 * read of the old one, and a signal of new data asks the same text again once
 * the read in flight ends.
 */
export function makeSearchRunner(
  registry: ViewRegistryHandle,
  tasks: Pick<ViewRunner, "run">,
  { poll = UNITS_POLL }: { readonly poll?: Duration.Input } = {},
): SearchRunner {
  const state = Atom.make<SearchViewState>(EMPTY);
  const extending = Atom.make<Extending>(NO_EXTENDING);
  const releases = [registry.mount(state), registry.mount(extending)];
  const answers = latestSlot(tasks.run);
  const polls = latestSlot(tasks.run);
  const extensions = new Set<Fiber.Fiber<unknown, unknown>>();
  let asking: Ask | null = null;
  let stale = false;

  const step = (event: SearchViewEvent) =>
    registry.set(state, searchViewStep(registry.get(state), event));

  const extend = (ask: Ask, to: (from: Shown) => Shown) => {
    const from = shownOf(registry.get(state));
    if (from?.ask === ask) step({ _tag: "Extended", from, to: to(from) });
  };

  const read = (ask: Ask, change: (current: Extending) => Extending) =>
    registry.update(extending, (current) =>
      change(current.ask === ask ? current : { ...NO_EXTENDING, ask }),
    );

  const settle = (ask: Ask, change: (current: Extending) => Extending) =>
    registry.update(extending, (current) =>
      current.ask === ask ? change(current) : current,
    );

  const extension = (effect: Effect.Effect<void, never, ViewServices>) => {
    const fiber = tasks.run(effect.pipe(withLogCategory("search-view")));
    extensions.add(fiber);
    fiber.addObserver(() => extensions.delete(fiber));
  };

  const land = (ask: Ask, outcome: Read) => {
    asking = null;
    switch (outcome.kind) {
      case "read": {
        const shown = readAnswer(ask, outcome.papers, outcome.hits);
        step({ _tag: "Answered", shown });
        if (!stale && unitsBuilding(shownIndexes(shown)))
          polls.run(
            Effect.sleep(poll).pipe(Effect.andThen(Effect.sync(again))),
          );
        break;
      }
      case "failed":
        step({ _tag: "Failed", ask, fault: outcome.fault });
        break;
      case "cancelled":
        break;
    }
    if (stale) again();
  };

  function ask(next: Ask): void {
    stale = false;
    polls.interrupt();
    for (const fiber of extensions) fiber.interruptUnsafe();
    registry.set(extending, NO_EXTENDING);
    step({ _tag: "Asked", ask: next });
    if (isBlank(next.text)) {
      asking = null;
      answers.interrupt();
      return;
    }
    asking = next;
    answers.run(
      answerOf(next, 0).pipe(
        Effect.flatMap((outcome) => Effect.sync(() => land(next, outcome))),
        withLogCategory("search-view"),
      ),
    );
  }

  function again(): void {
    if (asking !== null) {
      stale = true;
      return;
    }
    const next = askAgain(registry.get(state));
    if (next !== null) ask(next);
  }

  return {
    state,
    extending,
    ask,
    again,
    moreHits(paper) {
      const shown = shownOf(registry.get(state));
      if (!shown) return;
      const { ask } = shown;
      const current = registry.get(extending);
      if (current.ask === ask && current.hits.get(paper.key) === "loading")
        return;
      const asked = moreHitsRequest(ask, paper);
      read(ask, (now) => ({
        ...now,
        hits: withReading(now.hits, paper.key, "loading"),
      }));
      extension(
        Effect.flatMap(run(asked), (outcome) =>
          Effect.sync(() => {
            if (outcome.kind === "result")
              extend(ask, (from) =>
                withMoreHits(from, {
                  paper: paper.key,
                  asked,
                  result: outcome.result,
                }),
              );
            settle(ask, (now) => ({
              ...now,
              hits: withReading(
                now.hits,
                paper.key,
                outcome.kind === "failed" ? "failed" : null,
              ),
            }));
          }),
        ),
      );
    },
    morePapers() {
      const shown = shownOf(registry.get(state));
      if (!shown?.more) return;
      const { ask } = shown;
      const current = registry.get(extending);
      if (current.ask === ask && current.papers === "loading") return;
      read(ask, (now) => ({ ...now, papers: "loading" }));
      const page = Math.ceil(shown.papers.length / PAPERS_PAGE);
      extension(
        Effect.flatMap(answerOf(ask, page), (outcome) =>
          Effect.sync(() => {
            if (outcome.kind === "read")
              extend(ask, (from) =>
                withMorePapers(from, outcome.papers, outcome.hits),
              );
            settle(ask, (now) => ({
              ...now,
              papers: outcome.kind === "failed" ? "failed" : null,
            }));
          }),
        ),
      );
    },
    [Symbol.dispose]() {
      answers.interrupt();
      polls.interrupt();
      for (const fiber of extensions) fiber.interruptUnsafe();
      for (const release of releases) release();
    },
  };
}
