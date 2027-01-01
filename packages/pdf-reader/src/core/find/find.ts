import type { Offer } from "#/core/extensions/contribution.ts";
import type { Chapter } from "#/core/shell/progress.ts";
import type { KeptState } from "#/core/state/atoms.ts";
import type { FindState } from "#/core/types.ts";
import type { ReaderViewer } from "#/core/viewer/viewer.ts";
import { Equal } from "effect";

import type { HitGroup } from "./chapters.ts";
import { groupsOf } from "./chapters.ts";
import type { Hit, Hits, PageSpan, Place } from "./hits.ts";
import { hitAt, hitsOf, sentencesWithAll, stepFrom, wordsOf } from "./hits.ts";
import type { OfferedGroup } from "./list.ts";

export const FIND_LIMIT = 1000;

type FindType =
  | ""
  | "casesensitivitychange"
  | "entirewordchange"
  | "diacriticmatchingchange"
  | "highlightallchange";

const OPTION_TYPES = [
  ["caseSensitive", "casesensitivitychange"],
  ["entireWord", "entirewordchange"],
  ["matchDiacritics", "diacriticmatchingchange"],
  ["highlightAll", "highlightallchange"],
] as const;

export interface SearchResults {
  readonly hits: Hits;
  readonly groups: readonly HitGroup[];
  readonly offered: readonly OfferedGroup[];
  readonly at: number | null;
  readonly isWordByWord: boolean;
}

interface Run {
  readonly query: string;
  readonly words: readonly string[] | null;
  readonly pages: Hits["pages"][number][];
  pagesLeft: number | null;
  chapters: readonly Chapter[] | null;
}

const NEW_LIST_EVERY_MS = 100;
const LATE_AFTER_MS = 100;

type KeptFind = KeptState["find"];

interface FindOptions {
  readonly read: () => FindState;
  readonly update: (change: (find: KeptFind) => KeptFind) => void;
  readonly show: (
    results: SearchResults | null,
    change: { readonly isNewSearch: boolean },
  ) => void;
  readonly open: () => void;
  readonly chapters: () => Promise<readonly Chapter[]>;
  readonly inView: () => Place;
  readonly providers: () => readonly Offer<"search">[];
  readonly goTo: (hit: Hit) => void;
  readonly remember: (query: string) => void;
}

export class FindSession {
  readonly #viewer: ReaderViewer;
  readonly #options: FindOptions;
  #run: Run | null = null;
  #results: SearchResults | null = null;
  #resultsOf: Run | null = null;
  #listedAt = 0;
  #firstListedAt = 0;
  #offered: ReadonlyMap<number, OfferedGroup> = new Map();
  #asking: AbortController | null = null;
  #pendingStep: 1 | -1 | null = null;
  #highlightAll: boolean | null = null;
  #linkedQueryWaits = false;
  #waiting = false;

  constructor(viewer: ReaderViewer, options: FindOptions) {
    this.#viewer = viewer;
    this.#options = options;
    viewer.on<{ readonly pageIndex: number; readonly pagesLeft: number }>(
      "updatefindpagematches",
      ({ pageIndex, pagesLeft }) => this.#pageDone(pageIndex, pagesLeft),
    );
  }

  changed(previous: FindState, next: FindState): void {
    if (previous.open && !next.open) {
      this.#waiting = false;
      this.#pendingStep = null;
      if (this.#results && this.#results.hits.total > 0) this.#remember();
      this.#clearMarks();
      return;
    }
    if (!next.open) {
      if (OPTION_TYPES.some(([key]) => previous[key] !== next[key]))
        this.#run = null;
      return;
    }
    if (next.query !== previous.query || !previous.open) {
      const isLinked = this.#linkedQueryWaits;
      this.#linkedQueryWaits = false;
      this.#highlightAll = isLinked || null;
      const run = this.#run;
      if (run && run.query === next.query && run.pagesLeft !== null) {
        this.#waiting = run.pagesLeft > 0;
        this.#dispatchRun("highlightallchange");
      } else this.#search("");
      if (isLinked) this.again(false);
      return;
    }
    for (const [key, type] of OPTION_TYPES) {
      if (previous[key] === next[key]) continue;
      this.#highlightAll = null;
      if (type === "highlightallchange") this.#dispatchRun(type);
      else this.#search(type);
      return;
    }
  }

  fromHash(query: string): void {
    this.#linkedQueryWaits = true;
    this.#options.update((find) => ({ ...find, query }));
    this.#options.open();
  }

  dropLinked(): void {
    this.#linkedQueryWaits = false;
    this.#pendingStep = null;
  }

  shellStepped(): void {
    if (this.#linkedQueryWaits && !this.#options.read().open)
      this.#options.open();
  }

  again(findPrevious: boolean): boolean {
    const { open, query } = this.#options.read();
    if (!open || query.trim() === "") return false;
    this.#step(findPrevious ? -1 : 1);
    return true;
  }

  choose(index: number): void {
    const results = this.#results;
    if (!results || !this.#resultsAreOfThisRun) return;
    this.#pendingStep = null;
    this.#remember();
    this.#show({ ...results, at: index });
    this.#options.goTo(hitAt(results.hits, index));
  }

  providersChanged(): void {
    if (this.#resultsOf) this.#ask(this.#resultsOf, this.#offered);
  }

  get #resultsAreOfThisRun(): boolean {
    return this.#resultsOf === this.#run;
  }

  get waiting(): boolean {
    return this.#waiting;
  }

  reset(): void {
    this.#linkedQueryWaits = false;
    this.#end();
  }

  resume(): void {
    const { open, query } = this.#options.read();
    if (open && query !== "") this.#search("");
  }

  #end(): void {
    this.#run = null;
    this.#waiting = false;
    this.#pendingStep = null;
    this.#asking?.abort();
    this.#offered = new Map();
    this.#show(null);
  }

  #search(type: FindType): void {
    const { query } = this.#options.read();
    this.#pendingStep = null;
    if (query.trim() === "") {
      this.#end();
      this.#dispatch(type, "");
      return;
    }
    this.#start({ query, words: null, chapters: null }, type);
    this.#options.update((find) => ({
      ...find,
      phase: "pending",
      result: null,
    }));
  }

  #start(
    from: Pick<Run, "query" | "words" | "chapters">,
    type: FindType,
  ): void {
    const run: Run = { ...from, pages: [], pagesLeft: null };
    this.#run = run;
    this.#waiting = true;
    this.#dispatchRun(type);
    if (!run.chapters) this.outlineChanged();
  }

  outlineChanged(): void {
    const run = this.#run;
    if (!run) return;
    void this.#options.chapters().then((chapters) => {
      if (this.#run !== run) return;
      run.chapters = chapters;
      this.#list(run);
    });
  }

  #dispatchRun(type: FindType): void {
    const run = this.#run;
    if (run)
      this.#dispatch(type, run.words ? [...run.words] : run.query.trim());
  }

  #clearMarks(): void {
    this.#viewer.eventBus.dispatch("findbarclose", { source: this });
  }

  #dispatch(type: FindType, query: string | string[]): void {
    const find = this.#options.read();
    this.#viewer.eventBus.dispatch("find", {
      source: this,
      type,
      query,
      caseSensitive: find.caseSensitive,
      entireWord: find.entireWord,
      highlightAll: this.#highlightAll ?? find.highlightAll,
      matchDiacritics: find.matchDiacritics,
      findPrevious: false,
      listOnly: true,
    });
  }

  #pageDone(pageIndex: number, pagesLeft: number): void {
    const run = this.#run;
    if (!run) return;
    const isFirst = run.pagesLeft === null;
    const { matches, onNextPage } = this.#viewer.findMatches(pageIndex);
    const page = this.#viewer.pageText(pageIndex);
    run.pages[pageIndex] = !run.words
      ? {
          starts: matches.map(([start]) => start),
          hit: (at) => {
            const [start, length] = matches[at]!;
            const first: PageSpan = { pageIndex, start, length };
            return {
              match: { pageIndex, matchIndex: at },
              spans: [
                first,
                ...onNextPage
                  .filter(({ matchIndex }) => matchIndex === at)
                  .map(({ span }) => span),
              ],
            };
          },
        }
      : page &&
        sentencesWithAll(page, pageIndex, { words: run.words, matches });
    run.pagesLeft = pagesLeft;
    if (isFirst && !run.words) this.#ask(run, new Map());
    this.#list(run);
  }

  #list(run: Run): void {
    const { chapters, pagesLeft } = run;
    if (!chapters || pagesLeft === null) return;
    const settled = pagesLeft === 0;
    const now = performance.now();
    if (!settled && now - this.#listedAt < NEW_LIST_EVERY_MS) return;
    this.#listedAt = now;
    const hits = hitsOf(run.pages);
    const words = wordsOf(run.query);
    if (settled && hits.total === 0 && !run.words && words) {
      this.#start({ query: run.query, words, chapters }, "entirewordchange");
      return;
    }
    if (settled && hits.total === 0 && run.words) this.#clearMarks();
    const isNewSearch = this.#resultsOf !== run;
    const at = this.#resultsOf === run ? (this.#results?.at ?? null) : null;
    if (isNewSearch) this.#firstListedAt = now;
    this.#resultsOf = run;
    if (settled) this.#waiting = false;
    this.#show(
      {
        hits,
        groups: groupsOf(hits, chapters, (pageIndex) =>
          this.#viewer.pageText(pageIndex),
        ),
        offered: [...this.#offered.values()],
        at,
        isWordByWord: run.words !== null,
      },
      { isNewSearch },
    );
    if (this.#pendingStep !== null) this.#step(this.#pendingStep);
  }

  #step(by: 1 | -1): void {
    const run = this.#run;
    const results = this.#results;
    this.#pendingStep = by;
    if (!run || !results || !this.#resultsAreOfThisRun) return;
    const settled = run.pagesLeft === 0;
    const next = stepFrom(results.hits, by, {
      at: results.at,
      inView: this.#options.inView,
      settled,
    });
    if (next !== null) this.choose(next);
    else if (settled) this.#pendingStep = null;
  }

  #ask(run: Run, previous: ReadonlyMap<number, OfferedGroup>): void {
    this.#asking?.abort();
    const asking = new AbortController();
    this.#asking = asking;
    const { read, providers } = this.#options;
    const { caseSensitive, entireWord, matchDiacritics } = read();
    const offers = providers();
    const latest = new Map(previous);
    const show = () => {
      this.#offered = new Map(
        offers.flatMap(({ contributionId }) => {
          const group = latest.get(contributionId);
          return group ? [[contributionId, group]] : [];
        }),
      );
      if (this.#results && this.#resultsOf?.query === run.query)
        this.#show({ ...this.#results, offered: [...this.#offered.values()] });
    };
    show();
    for (const { contributionId, value } of offers)
      void value
        .search(
          {
            text: run.query.trim(),
            caseSensitive,
            entireWord,
            matchDiacritics,
          },
          asking.signal,
        )
        .then((rows) => {
          if (asking.signal.aborted || !rows) return;
          latest.set(contributionId, {
            id: `offered-${contributionId}`,
            name: value.name,
            rows,
            isLate:
              latest.get(contributionId)?.isLate ??
              (this.#resultsOf?.query === run.query &&
                performance.now() - this.#firstListedAt > LATE_AFTER_MS),
          });
          show();
        });
  }

  #remember(): void {
    const query = this.#resultsOf?.query.trim();
    if (query) this.#options.remember(query);
  }

  #show(
    results: SearchResults | null,
    change: { readonly isNewSearch: boolean } = { isNewSearch: false },
  ): void {
    this.#results = results;
    if (!results) this.#resultsOf = null;
    this.#options.show(results, change);
    const total = results?.hits.total ?? 0;
    const result: FindState["result"] =
      results && total > 0
        ? {
            current: results.at === null ? 0 : results.at + 1,
            total: Math.min(total, FIND_LIMIT),
            capped: total > FIND_LIMIT,
          }
        : null;
    const phase = !results
      ? "idle"
      : this.#waiting
        ? "pending"
        : total > 0
          ? "found"
          : "not-found";
    this.#options.update((find) =>
      find.phase === phase && Equal.equals(find.result, result)
        ? find
        : { ...find, phase, result },
    );
  }
}
