import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { buildQueryService } from "@zotlit/query-views/__fixtures__/item-query.ts";
import type { QueryFixture } from "@zotlit/query-views/__fixtures__/item-query.ts";
import { parseQueryFile } from "@zotlit/query-views/core/query-view/query-file.ts";
import { queryJobRunner } from "@zotlit/query-views/desktop/item-query/job.ts";
import { ViewPlanner } from "@zotlit/query-views/obsidian/query-view/view-plan/view-plan.ts";
import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import type { QueryViewRequest } from "@zotlit/query-views/worker/item-query/query-view.ts";
import { openScenarioApi } from "@zotlit/web-library/fake-zotero-api/scenario";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { webApiReadsService } from "@zotlit/zotero-reads/__fixtures__/web-api-reads.ts";
import { fakeApiFetch } from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";

import { cardHeader } from "./card-fields.ts";
import type { LibraryNode, ReadingStateFacet } from "./document.ts";
import {
  DEFAULT_LIBRARY_VIEW_DOCUMENT,
  libraryRowFields,
  libraryViewQuery,
  nodeCount,
  paperCountRequest,
  tagListRequest,
} from "./document.ts";

const ATTACHMENT_CASES = [
  {
    paper: "PPR2PDF2",
    attachment: {
      key: "ATT2PDF2",
      linkMode: 0,
      contentType: "application/pdf",
      path: "storage:stored.pdf",
    },
    pdf: true,
  },
  {
    paper: "PPR2LNKD",
    attachment: {
      key: "ATT2LNKD",
      linkMode: 2,
      contentType: "application/pdf",
      path: "attachments:linked.pdf",
      lastRead: 1_620_000_000,
    },
    pdf: true,
  },
  {
    paper: "PPR2SNAP",
    attachment: {
      key: "ATT2SNAP",
      linkMode: 1,
      contentType: "text/html",
      path: "storage:snapshot.html",
    },
    pdf: false,
  },
  {
    paper: "PPR2URLP",
    attachment: {
      key: "ATT2URLP",
      linkMode: 3,
      contentType: "application/pdf",
      path: null,
    },
    pdf: false,
  },
  { paper: "PPR2NADA", attachment: null, pdf: false },
] as const;

function seedAttachmentCases(sqlite: DatabaseSync) {
  const id = (sql: string, name: string) =>
    (sqlite.prepare(sql).get(name) as { id: number }).id;
  const type = (name: string) =>
    id(
      "select itemTypeID as id from itemTypesCombined where typeName = ?",
      name,
    );
  const title = id(
    "select fieldID as id from fieldsCombined where fieldName = ? and custom = 0",
    "title",
  );
  const insertItem = (typeName: string, key: string) =>
    Number(
      sqlite
        .prepare(
          "insert into items (itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key) values (?, '2021-05-01 09:00:00', '2021-05-01 09:00:00', '2021-05-01 09:00:00', 1, ?)",
        )
        .run(type(typeName), key).lastInsertRowid,
    );
  for (const { paper, attachment } of ATTACHMENT_CASES) {
    const paperID = insertItem("journalArticle", paper);
    const value = Number(
      sqlite.prepare("insert into itemDataValues (value) values (?)").run(paper)
        .lastInsertRowid,
    );
    sqlite
      .prepare(
        "insert into itemData (itemID, fieldID, valueID) values (?, ?, ?)",
      )
      .run(paperID, title, value);
    if (attachment === null) continue;
    sqlite
      .prepare(
        "insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path, lastRead) values (?, ?, ?, ?, ?, ?)",
      )
      .run(
        insertItem("attachment", attachment.key),
        paperID,
        attachment.linkMode,
        attachment.contentType,
        attachment.path,
        "lastRead" in attachment ? attachment.lastRead : null,
      );
  }
}

let stack: AsyncDisposableStack;
let sources: { file: QueryFixture; web: QueryFixture };

beforeAll(async () => {
  stack = new AsyncDisposableStack();
  const scenario = stack.use(
    openScenarioApi(undefined, { seed: seedAttachmentCases }),
  );
  const desktop = scenario.pair.desktop;
  const fileReads = stack.use(
    inProcessReadsService(
      sharedClientOpener(desktop.db as NodeDatabaseClient),
      { handlers: { queryJobs: queryJobRunner } },
    ),
  );
  const webReads = stack.use(
    webApiReadsService(
      {
        api: scenario.api,
        key: scenario.key,
        fetch: fakeApiFetch(scenario.api),
      },
      { queryJobs: makeQueryJobRunner({ meter: {} }) },
    ),
  );
  const build = (reads: typeof fileReads) =>
    buildQueryService(
      {
        reads: reads.reads,
        source: {
          sourceId: "captured-source",
          databasePath: desktop.path,
          dataDir: dirname(desktop.path),
          baseAttachmentPath: join(dirname(desktop.path), "linked"),
        },
        effective: () => MY_LIBRARY_SCOPE,
        basePath: dirname(desktop.path),
      },
      stack,
    );
  sources = { file: await build(fileReads), web: await build(webReads) };
});

afterAll(() => stack.disposeAsync());

const groupsOf = async (fixture: QueryFixture, request: QueryViewRequest) => {
  const outcome = await fixture.handle.run(
    request,
    new AbortController().signal,
  );
  if (outcome.kind !== "result") throw new Error(outcome.kind);
  return (outcome.result.groups ?? []).map(({ value, count }) => ({
    value,
    count,
  }));
};

describe("the Library View over the online library", () => {
  it.each<[string, QueryViewRequest]>([
    [
      "the paper count of each collection",
      paperCountRequest({ type: "personal" }),
    ],
    [
      "the tag list of My Library",
      tagListRequest(
        { kind: "library", library: { type: "personal" } },
        [],
        MY_LIBRARY_SCOPE,
      ),
    ],
  ])("gives %s of the local Zotero database", async (_, request) => {
    const web = await groupsOf(sources.web, request);
    expect(web.length).toBeGreaterThan(0);
    expect(web).toEqual(await groupsOf(sources.file, request));
  });
});

const MY_LIBRARY: LibraryNode = {
  kind: "library",
  library: { type: "personal" },
};

const rowsOf = async (fixture: QueryFixture, request: QueryViewRequest) => {
  const outcome = await fixture.handle.run(
    request,
    new AbortController().signal,
  );
  if (outcome.kind !== "result") throw new Error(outcome.kind);
  return outcome.result.rows ?? [];
};

const listRequest = (
  facets: readonly ReadingStateFacet[],
  tags: readonly string[] = [],
) => {
  const doc = {
    ...DEFAULT_LIBRARY_VIEW_DOCUMENT,
    node: MY_LIBRARY,
    facets,
    tags,
  };
  const query = libraryViewQuery(doc, {
    labels: { papers: "Papers" },
    scope: MY_LIBRARY_SCOPE,
  });
  const file = parseQueryFile(query.text);
  return new ViewPlanner({
    context: () => undefined,
    libraries: () => query.libraries,
    fields: (view) => libraryRowFields(view, MY_LIBRARY),
    host: () => null,
    notes: { itemKeys: () => [], read: () => ({ note: false }) },
  }).plan(file, file.views[0]!).request;
};

describe.each(["file", "web"] as const)(
  "the PDF filter of the Library View over the %s source",
  (name) => {
    it("passes the papers whose row shows the PDF mark, and counts them", async () => {
      const source = sources[name];
      const marked = (await rowsOf(source, listRequest([])))
        .filter(
          ({ values }) => cardHeader(values, { names: [], etAl: false }).pdf,
        )
        .map(({ indexedKey }) => indexedKey)
        .toSorted();
      const passed = (await rowsOf(source, listRequest(["pdf"])))
        .map(({ indexedKey }) => indexedKey)
        .toSorted();
      const count = nodeCount(MY_LIBRARY, ["pdf"], {
        scope: MY_LIBRARY_SCOPE,
        notes: { find: () => null },
      });
      expect(
        ATTACHMENT_CASES.map(({ paper }) => ({
          paper,
          mark: marked.includes(paper),
          passes: passed.includes(paper),
        })),
      ).toEqual(
        ATTACHMENT_CASES.map(({ paper, pdf }) => ({
          paper,
          mark: pdf,
          passes: pdf,
        })),
      );
      expect(passed).toEqual(marked);
      expect(count.count(await rowsOf(source, count.request))).toBe(
        marked.length,
      );
    });
  },
);

describe("the filters of the Library View over the online library", () => {
  it.each<[string, readonly ReadingStateFacet[], readonly string[]]>([
    ["unread", ["unread"], []],
    ["annotated", ["annotated"], []],
    ["the tag to-read", [], ["to-read"]],
  ])(
    "pass the papers of the local Zotero database: %s",
    async (_, facets, tags) => {
      const keys = async (fixture: QueryFixture) =>
        (await rowsOf(fixture, listRequest(facets, tags)))
          .map(({ indexedKey }) => indexedKey)
          .toSorted();
      const all = (await rowsOf(sources.web, listRequest([]))).length;
      const web = await keys(sources.web);
      expect(web.length).toBeGreaterThan(0);
      expect(web.length).toBeLessThan(all);
      expect(web).toEqual(await keys(sources.file));
    },
  );
});
