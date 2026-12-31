import type { KeptState } from "#/core/state/atoms.ts";
import type { FindState } from "#/core/types.ts";
import type { ReaderViewer } from "#/core/viewer/viewer.ts";

import { FindState as PdfFindState } from "@zotlit/pdfjs/viewer";

export const FIND_LIMIT = 1000;

interface MatchesCount {
  readonly current: number;
  readonly total: number;
}

type FindType =
  | ""
  | "again"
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

function resultOf(count: MatchesCount): FindState["result"] {
  if (count.total <= 0) return null;
  return {
    current: count.current,
    total: Math.min(count.total, FIND_LIMIT),
    capped: count.total > FIND_LIMIT,
  };
}

function sameResult(a: FindState["result"], b: FindState["result"]): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.current === b.current &&
      a.total === b.total &&
      a.capped === b.capped)
  );
}

type KeptFind = KeptState["find"];

function found(
  find: KeptFind,
  phase: FindState["phase"],
  result: FindState["result"],
): KeptFind {
  if (find.phase === phase && sameResult(find.result, result)) return find;
  return { ...find, phase, result };
}

function phaseOf(state: number): FindState["phase"] {
  switch (state) {
    case PdfFindState.PENDING:
      return "pending";
    case PdfFindState.NOT_FOUND:
      return "not-found";
    default:
      return "found";
  }
}

export class FindSession {
  readonly #viewer: ReaderViewer;
  readonly #read: () => FindState;
  readonly #update: (change: (find: KeptFind) => KeptFind) => void;
  readonly #searched: () => void;
  readonly #open: () => void;
  #highlightAll: boolean | null = null;
  /** The query of a link, until the shell opens the search. */
  #linked = false;
  #dispatched = false;

  constructor(
    viewer: ReaderViewer,
    options: {
      readonly read: () => FindState;
      readonly update: (change: (find: KeptFind) => KeptFind) => void;
      readonly searched: () => void;
      readonly open: () => void;
    },
  ) {
    this.#viewer = viewer;
    this.#read = options.read;
    this.#update = options.update;
    this.#searched = options.searched;
    this.#open = options.open;
    viewer.on<{ readonly state: number; readonly matchesCount: MatchesCount }>(
      "updatefindcontrolstate",
      ({ state, matchesCount }) => {
        if (state !== PdfFindState.PENDING) this.#dispatched = false;
        this.#update((find) =>
          find.query === ""
            ? find
            : found(find, phaseOf(state), resultOf(matchesCount)),
        );
      },
    );
    viewer.on<{ readonly matchesCount: MatchesCount }>(
      "updatefindmatchescount",
      ({ matchesCount }) => {
        this.#update((find) =>
          find.query === ""
            ? find
            : found(find, find.phase, resultOf(matchesCount)),
        );
      },
    );
  }

  changed(previous: FindState, next: FindState): void {
    if (previous.open && !next.open) {
      this.#dispatched = false;
      this.#viewer.eventBus.dispatch("findbarclose", { source: this });
      return;
    }
    if (!next.open) return;
    if (next.query !== previous.query || (!previous.open && next.query)) {
      this.#highlightAll = this.#linked || null;
      this.#linked = false;
      this.#search("", false);
      return;
    }
    for (const [key, type] of OPTION_TYPES) {
      if (previous[key] !== next[key]) {
        this.#highlightAll = null;
        this.#search(type, false);
        return;
      }
    }
  }

  fromHash(query: string): void {
    this.#linked = true;
    this.#update((find) => ({ ...find, query }));
    this.#open();
  }

  dropLinked(): void {
    this.#linked = false;
  }

  /** A link that came behind another tab opens the search when the reader is in front. */
  shellStepped(): void {
    if (this.#linked && !this.#read().open) this.#open();
  }

  again(findPrevious: boolean): boolean {
    const find = this.#read();
    if (!find.open || find.query === "") return false;
    this.#search("again", findPrevious);
    return true;
  }

  get waiting(): boolean {
    return this.#dispatched;
  }

  reset(): void {
    this.#linked = false;
    this.#update((find) => found(find, "idle", null));
  }

  resume(): void {
    const find = this.#read();
    if (find.open && find.query !== "") this.#dispatch("", false);
  }

  #search(type: FindType, findPrevious: boolean): void {
    this.#searched();
    this.#dispatch(type, findPrevious);
  }

  #dispatch(type: FindType, findPrevious: boolean): void {
    if (type !== "highlightallchange") this.#dispatched = true;
    const find = this.#read();
    if (find.query === "") {
      this.#update((current) => found(current, "idle", null));
    }
    this.#viewer.eventBus.dispatch("find", {
      source: this,
      type,
      query: find.query,
      caseSensitive: find.caseSensitive,
      entireWord: find.entireWord,
      highlightAll: this.#highlightAll ?? find.highlightAll,
      matchDiacritics: find.matchDiacritics,
      findPrevious,
    });
  }
}
