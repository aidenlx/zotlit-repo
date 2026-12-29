import type { Opened } from "#core/search-view/answer.ts";
import type {
  Ask,
  Paper,
  SearchViewEvent,
  SearchViewState,
  Shown,
} from "#core/search-view/model.ts";
import type { PdfPages } from "#core/search-view/tables.ts";
import type { Diagnostic } from "#worker/item-query/contract.ts";
import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewResult,
} from "#worker/item-query/query-view.ts";
import type { Fiber } from "effect";
import { Duration, Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

import type { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { searchWords } from "@zotlit/item-query";
import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import { latestSlot } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import type { SearchCloudPages } from "./cloud-pages.ts";

import {
  answerHitsRequest,
  hitsToReopen,
  moreHitsRequest,
  openedOf,
  pagePdfKeys,
  pageTextsRequest,
  PAPERS_PAGE,
  papersRequest,
  readAnswer,
  withMoreHits,
  withMorePapers,
  withPageTexts,
} from "#core/search-view/answer.ts";
import {
  askAgain,
  EMPTY,
  isBlank,
  searchViewStep,
  shownOf,
} from "#core/search-view/model.ts";
import { asksAgain, shownIndexes } from "#core/search-view/presentation.ts";
import {
  asksOnlyPages,
  asksPages,
  pagesJoinLater,
} from "#core/search-view/tables.ts";
import { QueryService } from "#obsidian/item-query/service.ts";
import { diagnostic } from "#worker/item-query/contract.ts";

export type Reading = "loading" | "failed";

/** The reads that extend the shown answer of one Ask: Show more under a paper, and the next page of papers. */
export interface Extending {
  readonly ask: Ask | null;
  readonly hits: ReadonlyMap<string, Reading>;
  readonly papers: Reading | null;
}

const NO_EXTENDING: Extending = {
  ask: null,
  hits: new Map(),
  papers: null,
};

const ANSWER_POLL = Duration.seconds(1);
const CLOUD_POLL = Duration.seconds(10);

const LONGEST_REST_MS = 150;

export type PageSource = "none" | "on-device" | SearchCloudPages;

type FileFacts = Pick<TargetOpener["Service"], "withoutFile">;

export interface SearchRunner extends Disposable {
  readonly state: Atom.Atom<SearchViewState>;
  readonly extending: Atom.Atom<Extending>;
  ask(ask: Ask): void;
  again(): void;
  moreHits(paper: Paper): void;
  morePapers(): void;
  readPageTexts(papers: readonly string[]): void;
}

type Read =
  | {
      readonly kind: "read";
      readonly papers: QueryViewResult;
      readonly hits: QueryViewResult | null;
      readonly withoutFile: ReadonlySet<string>;
    }
  | { readonly kind: "failed"; readonly fault: Diagnostic }
  | { readonly kind: "cancelled" };

type Answer =
  | { readonly kind: "answer"; readonly shown: Shown }
  | Exclude<Read, { readonly kind: "read" }>;

const run = (request: QueryViewRequest) =>
  Effect.flatMap(QueryService, (query) => query.run(request)).pipe(
    Effect.catch((error) =>
      Effect.logWarning("The Search View could not read the search").pipe(
        Effect.annotateLogs({ error }),
        Effect.as<QueryViewOutcome>({
          kind: "failed",
          diagnostic: diagnostic("database-error"),
        }),
      ),
    ),
  );

const failedOf = (
  outcome: Exclude<QueryViewOutcome, { kind: "result" }>,
): Exclude<Read, { readonly kind: "read" }> =>
  outcome.kind === "failed"
    ? { kind: "failed", fault: outcome.diagnostic }
    : outcome;

const answerOf = Effect.fn("SearchView.answer")(function* (
  request: QueryViewRequest,
  files: FileFacts,
) {
  const papers = yield* run(request);
  if (papers.kind !== "result") return failedOf(papers);
  const withoutFile = yield* files.withoutFile(
    pagePdfKeys(papers.result.rows ?? []),
  );
  const asked = answerHitsRequest(papers.result);
  if (asked === null)
    return {
      kind: "read",
      papers: papers.result,
      hits: null,
      withoutFile,
    } satisfies Read;
  const hits = yield* run(asked);
  if (hits.kind !== "result") return failedOf(hits);
  return {
    kind: "read",
    papers: papers.result,
    hits: hits.result,
    withoutFile,
  } satisfies Read;
});

const answerFor = Effect.fn("SearchView.ask")(function* (
  ask: Ask,
  opened: Opened | null,
  {
    pageSource,
    files,
    preview,
    pageRead,
  }: {
    readonly pageSource: PageSource;
    readonly files: FileFacts;
    readonly preview: (shown: Shown) => void;
    readonly pageRead: { lastMs: number };
  },
) {
  const words = asksPages(ask.kinds) ? searchWords(ask.search) : null;
  const inCloud =
    typeof pageSource === "function" && words !== null
      ? { search: pageSource, words }
      : null;
  let library: Shown | null = null;
  if (
    opened === null &&
    (inCloud
      ? !asksOnlyPages(ask.kinds)
      : pageSource === "on-device" && words !== null && pagesJoinLater(ask))
  ) {
    const first = yield* answerOf(papersRequest(ask), files);
    if (first.kind !== "read") return first;
    library = readAnswer(ask, first.papers, {
      annotations: first.hits,
      withoutFile: first.withoutFile,
      pdfPages: "none",
    });
    if (library.papers.length > 0) preview(library);
    // The one worker of the database cannot stop a read, so the next key would wait for it.
    if (!inCloud)
      yield* Effect.sleep(Math.min(pageRead.lastMs, LONGEST_REST_MS));
  }
  let pdfPages: PdfPages = pageSource === "on-device" ? "on-device" : "none";
  if (inCloud) {
    const held = typeof opened?.pdfPages === "object" ? opened.pdfPages : null;
    pdfPages = held ?? (yield* inCloud.search(inCloud.words)) ?? "none";
    if (pdfPages === "none" && library !== null)
      return { kind: "answer", shown: library } satisfies Answer;
  }
  const [took, read] = yield* Effect.timed(
    answerOf(
      papersRequest(ask, {
        pages: opened?.paperPages,
        withPageText: opened?.withPageText,
        pdfPages,
      }),
      files,
    ),
  );
  pageRead.lastMs = Duration.toMillis(took);
  if (read.kind !== "read") return read;
  let shown = readAnswer(ask, read.papers, {
    annotations: read.hits,
    pdfPages,
    withoutFile: read.withoutFile,
  });
  for (const more of opened ? hitsToReopen(shown, opened) : []) {
    const outcome = yield* answerOf(more.asked, files);
    if (outcome.kind !== "read") return outcome;
    shown = withMoreHits(shown, {
      ...more,
      result: outcome.papers,
      annotations: outcome.hits,
      withoutFile: outcome.withoutFile,
    });
  }
  return { kind: "answer", shown } satisfies Answer;
});

const cloudPrepares = ({ pdfPages }: Shown) =>
  typeof pdfPages === "object" && pdfPages.state._tag === "Building";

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
 * read of the old one. A signal of new data asks the same Ask again once the
 * reads in flight end, and reads again the papers and the hits that the person
 * opened; Show more of the person stops that read and starts it again after.
 */
export function makeSearchRunner(
  registry: ViewRegistryHandle,
  tasks: Pick<ViewRunner, "run">,
  {
    pageSource,
    files,
  }: { readonly pageSource: () => PageSource; readonly files: FileFacts },
): SearchRunner {
  const state = Atom.make<SearchViewState>(EMPTY);
  const extending = Atom.make<Extending>(NO_EXTENDING);
  const releases = [registry.mount(state), registry.mount(extending)];
  const answers = latestSlot(tasks.run);
  const polls = latestSlot(tasks.run);
  const extensions = new Set<Fiber.Fiber<unknown, unknown>>();
  const pageRead = { lastMs: 0 };
  let readingTexts: { readonly ask: Ask; readonly papers: Set<string> } | null =
    null;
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

  const extension = (
    ask: Ask,
    effect: Effect.Effect<void, never, ViewServices>,
  ) => {
    if (asking === ask) {
      answers.interrupt();
      asking = null;
      stale = true;
    }
    extendWith(effect);
  };

  const extendWith = (effect: Effect.Effect<void, never, ViewServices>) => {
    const fiber = tasks.run(effect.pipe(withLogCategory("search-view")));
    extensions.add(fiber);
    fiber.addObserver(() => {
      extensions.delete(fiber);
      if (stale) again();
    });
  };

  const askLater = (wait: Duration.Duration, then: () => void) =>
    polls.run(Effect.sleep(wait).pipe(Effect.andThen(Effect.sync(then))));

  const land = (ask: Ask, outcome: Answer) => {
    asking = null;
    switch (outcome.kind) {
      case "answer": {
        const { shown } = outcome;
        step({ _tag: "Answered", shown });
        if (stale) break;
        if (asksAgain(shownIndexes(shown))) askLater(ANSWER_POLL, again);
        else if (cloudPrepares(shown))
          askLater(CLOUD_POLL, () => again({ refreshesCloud: true }));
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

  const start = (next: Ask, opened: Opened | null) => {
    stale = false;
    polls.interrupt();
    step({ _tag: "Asked", ask: next });
    if (isBlank(next)) {
      asking = null;
      answers.interrupt();
      return;
    }
    asking = next;
    answers.run(
      answerFor(next, opened, {
        pageSource: pageSource(),
        files,
        preview: (shown) => step({ _tag: "Previewed", shown }),
        pageRead,
      }).pipe(
        Effect.flatMap((outcome) => Effect.sync(() => land(next, outcome))),
        withLogCategory("search-view"),
      ),
    );
  };

  function ask(next: Ask): void {
    stale = false;
    for (const fiber of extensions) fiber.interruptUnsafe();
    registry.set(extending, NO_EXTENDING);
    start(next, null);
  }

  function again({ refreshesCloud = false } = {}): void {
    if (asking !== null || extensions.size > 0) {
      stale = true;
      return;
    }
    const now = registry.get(state);
    const shown = shownOf(now);
    if (now._tag !== "Empty" && shown?.ask === now.ask)
      return start(now.ask, {
        ...openedOf(shown),
        ...(refreshesCloud && { pdfPages: "none" }),
      });
    const next = askAgain(now);
    if (next !== null) ask(next);
    else stale = false;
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
      const asked = moreHitsRequest(shown, paper);
      read(ask, (now) => ({
        ...now,
        hits: withReading(now.hits, paper.key, "loading"),
      }));
      extension(
        ask,
        Effect.flatMap(answerOf(asked, files), (outcome) =>
          Effect.sync(() => {
            if (outcome.kind === "read")
              extend(ask, (from) =>
                withMoreHits(from, {
                  paper: paper.key,
                  asked,
                  result: outcome.papers,
                  annotations: outcome.hits,
                  withoutFile: outcome.withoutFile,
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
      const { ask, pdfPages } = shown;
      const current = registry.get(extending);
      if (current.ask === ask && current.papers === "loading") return;
      read(ask, (now) => ({ ...now, papers: "loading" }));
      const page = Math.ceil(shown.papers.length / PAPERS_PAGE);
      extension(
        ask,
        Effect.flatMap(
          answerOf(papersRequest(ask, { page, pdfPages }), files),
          (outcome) =>
            Effect.sync(() => {
              if (outcome.kind === "read")
                extend(ask, (from) =>
                  withMorePapers(from, outcome.papers, {
                    annotations: outcome.hits,
                    withoutFile: outcome.withoutFile,
                  }),
                );
              settle(ask, (now) => ({
                ...now,
                papers: outcome.kind === "failed" ? "failed" : null,
              }));
            }),
        ),
      );
    },
    readPageTexts(papers) {
      const now = registry.get(state);
      const shown = shownOf(now);
      if (now._tag === "Empty" || !shown || shown.ask !== now.ask) return;
      const { ask } = shown;
      if (readingTexts?.ask !== ask) readingTexts = { ask, papers: new Set() };
      const reading = readingTexts.papers;
      const asked = papers.filter((paper) => !reading.has(paper));
      if (asked.length === 0) return;
      for (const paper of asked) reading.add(paper);
      extendWith(
        Effect.flatMap(run(pageTextsRequest(ask, asked)), (outcome) =>
          Effect.sync(() => {
            for (const paper of asked) reading.delete(paper);
            if (outcome.kind === "result")
              extend(ask, (from) => withPageTexts(from, outcome.result));
          }),
        ),
      );
    },
    [Symbol.dispose]() {
      stale = false;
      answers.interrupt();
      polls.interrupt();
      for (const fiber of extensions) fiber.interruptUnsafe();
      for (const release of releases) release();
    },
  };
}
