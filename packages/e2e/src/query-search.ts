import type {
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
} from "@zotlit/query-views/worker/item-query/query-view.ts";
import type { Diagnostic } from "@zotlit/query-views/worker/item-query/render.ts";

import { obRun, obRunUntil } from "./obsidian-cli.ts";

export type SearchAnswer =
  | {
      readonly kind: "result";
      readonly rows: readonly Pick<QueryViewRow, "indexedKey" | "values">[];
      readonly search: NonNullable<QueryViewResult["search"]> | null;
    }
  | {
      readonly kind: "failed";
      readonly code: string;
      readonly message: Diagnostic;
    }
  | { readonly kind: "cancelled" };

interface HeldSearch {
  answer: SearchAnswer | null;
  stop(): void;
}

declare module "./page-helpers.ts" {
  interface PageScratch {
    heldSearches?: Record<string, HeldSearch>;
  }
}

export const SEARCH_FIELDS = ["title", "matches"] as const;

export const searchRequest = (search: string): QueryViewRequest => ({
  from: "items",
  search,
  fields: SEARCH_FIELDS,
});

export interface CommentHit {
  readonly key: string;
  readonly comment: string;
  readonly pageLabel: string;
  readonly word: string;
}

export const searchRow = (
  paper: { readonly key: string; readonly title: string },
  { key, comment, pageLabel, word }: CommentHit,
): Pick<QueryViewRow, "indexedKey" | "values"> => {
  const start = comment.indexOf(word);
  if (start < 0) throw new Error(`The comment "${comment}" has no "${word}"`);
  return {
    indexedKey: paper.key,
    values: {
      title: paper.title,
      matches: [
        {
          kind: "annotation",
          key,
          field: "comment",
          ...(pageLabel ? { pageLabel } : {}),
          snippet: comment,
          ranges: [[start, start + word.length]],
        },
      ],
    },
  };
};

export const readyIndexes = [
  { index: "items", state: { _tag: "Ready", updating: false }, cut: false },
  { index: "units", state: { _tag: "Ready", updating: false }, cut: false },
] as const;

type AnswerSearch = NonNullable<QueryViewResult["search"]>;

export const oneCommentSearch = (
  word: string,
  more: Partial<AnswerSearch> = {},
): AnswerSearch => ({
  terms: [[{ text: word, quoted: false, excluded: false }]],
  conditions: [],
  filter: null,
  rest: word,
  hints: [],
  indexes: readyIndexes,
  found: {
    item: { count: 0, atLeast: false },
    annotation: { count: 1, atLeast: false },
    note: { count: 0, atLeast: false },
    abstract: { count: 0, atLeast: false },
  },
  ...more,
});

export const positiveColorIndexes = [readyIndexes[1]] as const;

export const indexesReadyOf =
  (indexes: readonly { readonly index: string }[]) =>
  (answer: SearchAnswer | null): boolean =>
    answer?.kind === "result" &&
    answer.search?.indexes.map(({ index }) => index).join() ===
      indexes.map(({ index }) => index).join() &&
    answer.search.indexes.every(
      ({ state }) => state._tag === "Ready" && !state.updating,
    );

export const indexesReady = indexesReadyOf(readyIndexes);

export const searchSettled = (answer: {
  readonly search?: AnswerSearch | null;
}): boolean =>
  answer.search?.indexes.every(
    ({ state }) => state._tag === "Ready" && !state.updating,
  ) === true;

export async function holdSearch(
  vaultId: string,
  name: string,
  request: QueryViewRequest,
): Promise<AsyncDisposable> {
  await obRun(
    vaultId,
    ({ page, zotlit }, { name, request }) => {
      const s = zotlit.services;
      const searches = (page.scratch.heldSearches ??= {});
      searches[name]?.stop();
      const controller = new AbortController();
      const held: HeldSearch = { answer: null, stop: () => controller.abort() };
      searches[name] = held;
      let started = 0;
      const rerun = async () => {
        const run = ++started;
        const outcome = await s.query.run(request, controller.signal);
        if (run !== started || controller.signal.aborted) return;
        held.answer =
          outcome.kind === "result"
            ? {
                kind: "result",
                rows: (outcome.result.rows ?? []).map(
                  ({ indexedKey, values }) => ({ indexedKey, values }),
                ),
                search: outcome.result.search ?? null,
              }
            : outcome.kind === "failed"
              ? {
                  kind: "failed",
                  code: outcome.diagnostic.code,
                  message: outcome.diagnostic.message,
                }
              : { kind: "cancelled" };
      };
      const stopEvents = s.bridge.subscribe(
        s.zoteroReads.events,
        ({ _tag }) => {
          if (_tag === "changed" || _tag === "search-index") void rerun();
        },
      );
      held.stop = () => {
        stopEvents();
        controller.abort();
      };
      void rerun();
    },
    { name, request },
  );
  return {
    [Symbol.asyncDispose]: () =>
      obRun(
        vaultId,
        ({ page }, { name }) => {
          page.scratch.heldSearches?.[name]?.stop();
          delete page.scratch.heldSearches?.[name];
        },
        { name },
      ),
  };
}

export async function heldSearchUntil(
  vaultId: string,
  {
    name,
    ready,
    what,
  }: {
    readonly name: string;
    readonly ready: (answer: SearchAnswer | null) => boolean;
    readonly what: string;
  },
): Promise<SearchAnswer | null> {
  return await obRunUntil<{ name: string }, SearchAnswer | null>(
    vaultId,
    ({ page }, { name }) => page.scratch.heldSearches?.[name]?.answer ?? null,
    { name },
    { ready, what, tries: 120 },
  );
}
