import type { SearchRequest } from "#__fixtures__/item-query/search-scenario.ts";
import type { QueryFileDataset } from "#core/query-view/query-file.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/item-query";
import type { QueryDataset } from "@zotlit/item-query";

import {
  answeredResult,
  FIXTURE_LIBRARY,
  openSearchDatabase,
  searchReads,
} from "#__fixtures__/item-query/search-scenario.ts";
import { parseQueryFile } from "#core/query-view/query-file.ts";
import { searchQueryFileText } from "#core/query-view/search-query-file.ts";
import { searchHasWord } from "#core/query-view/view-search.ts";
import { ViewPlanner } from "#obsidian/query-view/view-plan/view-plan.ts";

const ENGINES: Readonly<Record<QueryFileDataset, QueryDataset>> = {
  items: ITEMS,
  attachments: ATTACHMENTS,
  annotations: ANNOTATIONS,
};

const SEARCHES: readonly (readonly [QueryFileDataset, string])[] = [
  ["items", "sampling"],
  ["items", '"literature review"'],
  ["items", "sampling OR exact"],
  ["items", "exact -group"],
  ["items", "研究方法"],
  ["items", "tag:to-read sampling"],
  ["items", "author:lovelace exact"],
  ["items", "year:2019..2021 review"],
  ["items", "type:book sampling"],
  ["items", "collection:methods review"],
  ["items", "color:yellow sampling"],
  ["items", "-color:yellow sampling"],
  ["items", "tag:to-read OR tag:methods"],
  ["items", "author:lovelace"],
  ["items", "color:yellow tag:to-read"],
  ["attachments", "sampling"],
  ["attachments", "color:yellow review"],
  ["attachments", "author:lovelace"],
  ["annotations", "sampling"],
  ["annotations", "review OR marginalia"],
  ["annotations", "color:yellow review"],
  ["annotations", "tag:to-read 研究方法"],
  ["annotations", "color:yellow"],
];

const planner = new ViewPlanner({
  context: () => undefined,
  host: () => null,
  notes: { itemKeys: () => [], read: () => ({ note: false }) },
});

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the query file of a search${skip}`,
  () => {
    it.effect(
      "gives the rows and the matches of the search, from its words in search and its conditions as rows",
      () =>
        Effect.gen(function* () {
          using database = openSearchDatabase();
          const reads = yield* searchReads(database.db);
          const answers = [];
          for (const [from, text] of SEARCHES) {
            const dataset = ENGINES[from];
            const first = yield* reads.query(dataset, {
              search: text,
              fields: [],
              limit: null,
            });
            const read = answeredResult(first).search!;
            const file = parseQueryFile(
              searchQueryFileText({
                from,
                name: text,
                search: read.rest,
                filter: read.filter,
              }),
            );
            const view = file.views[0]!;
            expect(view.problems, text).toEqual([]);
            const { request } = planner.plan(file, view);
            const asked: SearchRequest = {
              fields: request.fields,
              limit: request.limit,
            };
            const searchAnswer = yield* reads.query(dataset, {
              ...asked,
              search: text,
            });
            const fileAnswer = yield* reads.query(dataset, {
              ...asked,
              ...(request.search !== undefined && { search: request.search }),
              ...(request.filter !== undefined && { filter: request.filter }),
            });
            const searched = answeredResult(searchAnswer);
            const opened = answeredResult(fileAnswer);
            const words = searchHasWord(text);
            expect(request.fields?.includes("matches"), text).toBe(words);
            expect(opened.rows, text).toEqual(searched.rows);
            answers.push({
              from,
              text,
              rows: searched.rows?.length ?? 0,
              words,
            });
          }
          expect(
            answers.filter(({ rows }) => rows === 0).map(({ text }) => text),
          ).toEqual([]);
        }).pipe(Effect.scoped),
    );
  },
);
