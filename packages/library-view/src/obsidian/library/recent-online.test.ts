import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildQueryService } from "@zotlit/query-views/__fixtures__/item-query.ts";
import type { QueryFixture } from "@zotlit/query-views/__fixtures__/item-query.ts";
import { parseQueryFile } from "@zotlit/query-views/core/query-view/query-file.ts";
import { ViewPlanner } from "@zotlit/query-views/obsidian/query-view/view-plan/view-plan.ts";
import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import { generateAccount } from "@zotlit/web-library/fake-zotero-api/workload-library";
import { PROFILES } from "@zotlit/web-library/fake-zotero-api/workloads";
import { webApiReadsService } from "@zotlit/zotero-reads/__fixtures__/web-api-reads.ts";
import {
  FAKE_API_URL,
  fakeApiFetch,
} from "@zotlit/zotero-reads/__fixtures__/web-api.ts";

import {
  DEFAULT_LIBRARY_VIEW_DOCUMENT,
  libraryRowFields,
  libraryViewQuery,
} from "./document.ts";

const CHILD_TYPES: readonly string[] = ["note", "attachment", "annotation"];

const isPaper = ({ data }: { data: Record<string, unknown> }) =>
  data.parentItem === undefined &&
  !CHILD_TYPES.includes(String(data.itemType)) &&
  data.deleted === undefined;

/** The collector workload at about 1,000 papers; ten of the 70 newest papers have 1,000 authors each. */
function heavyAuthors() {
  const profile = PROFILES.collector;
  const api = new FakeZoteroApi({
    userID: 42,
    username: "reader",
    baseUrl: FAKE_API_URL,
  });
  generateAccount(
    api,
    profile.account(1000 / profile.account(1).user.items),
    1,
  );
  const items = [...api.user.items.values()];
  const people = items.flatMap(({ data }) => data.creators ?? []);
  const papers = items
    .filter((item) => isPaper(item) && Array.isArray(item.data.creators))
    .toSorted((a, b) =>
      String(b.data.dateAdded).localeCompare(String(a.data.dateAdded)),
    )
    .filter((_, i) => i % 7 === 3)
    .slice(0, 10);
  for (const [i, paper] of papers.entries())
    (paper.data as { creators: unknown }).creators = Array.from(
      { length: 1000 },
      (_, n) => ({
        ...people[(n * 7 + i) % people.length]!,
        creatorType: "author",
      }),
    );
  const key = newApiKey();
  api.addKey(key, READ_ALL_ACCESS);
  const count = items.filter(isPaper).length;
  return {
    api,
    key,
    fetch: fakeApiFetch(api),
    papers: Math.min(count, 1000),
    heavy: new Set(papers.map(({ data }) => String(data.key))),
  };
}

/** The request of the Library View's Recent rows, planned as the view plans it. */
function recentRequest() {
  const node = DEFAULT_LIBRARY_VIEW_DOCUMENT.node;
  const query = libraryViewQuery(DEFAULT_LIBRARY_VIEW_DOCUMENT, {
    labels: { papers: "Papers" },
    scope: { mode: "all" },
  });
  const file = parseQueryFile(query.text);
  return new ViewPlanner({
    context: () => undefined,
    libraries: () => query.libraries,
    fields: (view) => libraryRowFields(view, node),
    host: () => null,
    notes: { itemKeys: () => [], read: () => ({ note: false }) },
  }).plan(file, file.views[0]!).request;
}

let stack: AsyncDisposableStack;
let library: ReturnType<typeof heavyAuthors>;
let fixture: QueryFixture;

beforeAll(async () => {
  stack = new AsyncDisposableStack();
  library = heavyAuthors();
  const reads = stack.use(
    webApiReadsService(library, {
      budgetBytes: 64 * 1024 * 1024,
      queryJobs: makeQueryJobRunner({ meter: {} }),
    }),
  );
  const path = "/zotlit/test/zotero.sqlite";
  fixture = await buildQueryService(
    {
      reads: reads.reads,
      source: {
        sourceId: "web-api",
        databasePath: path,
        dataDir: dirname(path),
        baseAttachmentPath: join(dirname(path), "linked"),
      },
      basePath: dirname(path),
    },
    stack,
  );
}, 120_000);

afterAll(() => stack.disposeAsync());

describe("Recent of the Library View on an online library", () => {
  it("shows the 1,000 latest papers when ten of them have 1,000 authors", async () => {
    const outcome = await fixture.handle.run(
      recentRequest(),
      new AbortController().signal,
    );
    expect(outcome.kind === "failed" ? outcome.diagnostic.code : null).toBe(
      null,
    );
    if (outcome.kind !== "result") throw new Error(outcome.kind);
    const rows = outcome.result.rows ?? [];
    expect(rows).toHaveLength(library.papers);
    const heavy = rows.filter((row) => library.heavy.has(row.indexedKey));
    expect(heavy).toHaveLength(library.heavy.size);
    for (const row of heavy)
      expect(row.values["creatorLine"]).toMatchObject({ count: 1000 });
  }, 120_000);
});
