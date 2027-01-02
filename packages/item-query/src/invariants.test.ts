import { Cause, Effect, Exit } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BULK_FIFTH_TAG,
  BULK_LIBRARY,
  BULK_TAG,
  bulkItemKey,
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
  seedBulkLibrary,
  seedBulkAnnotations,
  seedBulkAttachments,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { ITEM_QUERY_READERS } from "@zotlit/db/__fixtures__/internals";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";

import { searchModel } from "./__fixtures__/search-model.ts";
import type { Run, RunEvent, RunOptions } from "./__fixtures__/test-helpers.ts";
import { boundValue, runEffect } from "./__fixtures__/test-helpers.ts";
import type { CandidateFallback } from "./candidate-plan.ts";
import { CANDIDATE_FALLBACKS } from "./candidate-plan.ts";
import type { ItemQueryRequest, QueryResult } from "./index.ts";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  collectQuery,
  consumeQuery,
  ItemQuerySearch,
  ITEMS,
} from "./index.ts";

const BULK_ITEMS = 2600;
const BULK_CAP = 650;

const databases = new DisposableStack();

afterAll(() => {
  databases.dispose();
});

type Copy =
  | "sweep"
  | "items"
  | "bounded"
  | "attachments"
  | "annotations"
  | "standalone"
  | "relations";

const copies = new Map<Copy, Promise<ScenarioDatabase<NodeDatabaseClient>>>();

function database(copy: Copy): Promise<ScenarioDatabase<NodeDatabaseClient>> {
  let opened = copies.get(copy);
  if (!opened) {
    opened = open(copy);
    copies.set(copy, opened);
  }
  return opened;
}

async function open(copy: Copy): Promise<ScenarioDatabase<NodeDatabaseClient>> {
  const opened = databases.use(
    openScenarioDatabase(connectClient, { annotations: copy === "relations" }),
  );
  const { sqlite } = opened;
  if (copy === "relations") return opened;
  seedBulkLibrary(sqlite, copy === "bounded" ? 4_501 : BULK_ITEMS);
  if (copy === "sweep") {
    sqlite.exec(`update itemDataValues set value = value || ' common'
      where valueID in (select d.valueID from itemData d
        join itemTags it on it.itemID = d.itemID
        join tags t on t.tagID = it.tagID where t.name = 'bulk-fifth');
      update itemDataValues set value = value || ' newest'
        where valueID in (select valueID from itemData where itemID > 2250);
      insert into items (itemID, itemTypeID, libraryID, key)
        select 20000, itemTypeID, 1, 'FAR22222' from items limit 1;`);
  }
  if (copy === "items") {
    sqlite.exec(`create table itemIndexItems (
        itemID integer primary key,
        libraryID integer not null,
        key text not null,
        citationKey text not null,
        modified text not null,
        activity integer);
      insert into itemIndexItems
        select itemID, libraryID, key, '', dateModified,
          unixepoch(dateModified) * 1000
        from items where libraryID = ${BULK_LIBRARY.libraryID};`);
  }
  if (copy === "bounded") seedBulkAnnotations(sqlite, 6_001);
  if (copy === "attachments") seedBulkAttachments(sqlite, BULK_ITEMS);
  if (copy === "annotations" || copy === "standalone")
    seedBulkAnnotations(sqlite, BULK_ITEMS);
  if (copy === "standalone")
    sqlite.exec(`update itemAttachments set parentItemID = null
      where itemID = (select itemID from items where key = 'BULKPDF2')`);
  const dataset =
    copy === "attachments"
      ? ATTACHMENTS
      : copy === "annotations" || copy === "standalone"
        ? ANNOTATIONS
        : ITEMS;
  resultOf(
    await runEffect(
      collectQuery(dataset, {
        fields: [],
        limit: 1,
        libraries: [BULK_LIBRARY],
      }),
      { client: opened.db },
    ),
  );
  return opened;
}

type Request = Omit<ItemQueryRequest, "libraries">;

async function run(
  request: Request,
  options: Omit<RunOptions, "client"> & {
    libraries?: ItemQueryRequest["libraries"];
    annotation?: boolean;
    attachment?: boolean;
    standalone?: boolean;
    relation?: boolean;
    bound?: boolean;
    sweep?: boolean;
    namedPapers?: null;
  } = {},
) {
  const {
    libraries = [BULK_LIBRARY],
    annotation = false,
    attachment = false,
    standalone = false,
    relation = false,
    bound = false,
    sweep = false,
    namedPapers,
    ...rest
  } = options;
  const copy = sweep
    ? "sweep"
    : bound
      ? "bounded"
      : attachment
        ? "attachments"
        : standalone
          ? "standalone"
          : annotation
            ? "annotations"
            : "items";
  const { db, sqlite } = await database(copy);
  const query = collectQuery(
    relation
      ? ITEMS
      : attachment
        ? ATTACHMENTS
        : annotation
          ? ANNOTATIONS
          : ITEMS,
    {
      ...request,
      libraries,
    },
  );
  return runEffect(
    request.search === undefined && request.countMode === undefined
      ? query
      : query.pipe(
          Effect.provideService(ItemQuerySearch, {
            ...searchModel(sqlite),
            ...(namedPapers === null && {
              namedPapers: () => Effect.succeed(null),
            }),
          }),
        ),
    { client: db, ...rest },
  );
}

function resultOf(of: Run<QueryResult, unknown>): QueryResult {
  if (!Exit.isSuccess(of.exit)) throw new Error(String(of.exit.cause));
  return of.exit.value;
}

function itemsRead(events: readonly RunEvent[], reader: string): number[] {
  return events.flatMap((event) => {
    if (event.type !== "statement" || event.statement.reader !== reader) {
      return [];
    }
    const { rows } = event.statement;
    return reader.endsWith("hydrate-chunk")
      ? new Set(rows.map((row) => (row as { itemID: number }).itemID)).size
      : rows.length;
  });
}

function statementCheckpoints(events: readonly RunEvent[]): number[] {
  const readers = new Map<string, { first: number; last: number }>();
  events.forEach((event, index) => {
    if (event.type !== "statement") return;
    const reader = event.statement.reader;
    const span = readers.get(reader);
    if (span) span.last = index;
    else readers.set(reader, { first: index, last: index });
  });
  return [
    ...new Set(
      [...readers.values()].flatMap(({ first, last }) => [first, last]),
    ),
  ].sort((a, b) => a - b);
}

function pauseCheckpoints(events: readonly RunEvent[]): number[] {
  const pauses = events.flatMap((event, index) =>
    event.type === "pause" ? [index] : [],
  );
  if (pauses.length === 0) return [];
  const selected = new Set<number>([pauses[0]!, pauses.at(-1)!]);
  for (const statement of statementCheckpoints(events)) {
    const pause = events.findIndex(
      (event, index) => index > statement && event.type === "pause",
    );
    if (pause !== -1) selected.add(pause);
  }
  for (let index = 0; index < pauses.length;) {
    const start = index;
    while (
      index + 1 < pauses.length &&
      pauses[index + 1] === pauses[index]! + 1
    )
      index++;
    if (index > start) {
      selected.add(pauses[start]!);
      selected.add(pauses[Math.floor((start + index) / 2)]!);
      selected.add(pauses[index]!);
    }
    index++;
  }
  return [...selected].sort((a, b) => a - b);
}

function cancelAt(
  index: number,
): Pick<RunOptions, "signal" | "onEvent" | "onResume"> {
  const controller = new AbortController();
  let seen = 0;
  let inPause = false;
  return {
    signal: controller.signal,
    onEvent: (event) => {
      if (seen++ !== index) return;
      if (event.type === "pause") inPause = true;
      else controller.abort();
    },
    onResume: () => {
      if (inPause) controller.abort();
    },
  };
}

const byTitle = [{ field: "title", direction: "asc" }] as const;

const LOOKUP_READERS: ReadonlySet<string> = new Set([
  "layout",
  "libraries",
  "library-row-count",
  "max-item-id",
  "attachment-row-count",
  "annotation-row-count",
  "field-vocabulary",
  "collection-paths",
  "tag-values",
  "tag-names",
  "tag-use",
  "use-papers",
]);

const PLAN_PATHS: readonly {
  name: string;
  category?: "text-sweep";
  expectedFallback?: CandidateFallback | null;
  request: Request;
  annotation?: boolean;
  attachment?: boolean;
  standalone?: boolean;
  relation?: boolean;
  bound?: boolean;
  sweep?: boolean;
  recentRows?: true;
  namedPapers?: null;
  result?: Pick<QueryResult, "returnedCount" | "truncated">;
  libraries?: ItemQueryRequest["libraries"];
  reads: Record<string, number[]>;
}[] = [
  {
    name: "a text sweep within the cap",
    category: "text-sweep",
    expectedFallback: null,
    request: {
      filter: 'title.contains("02599")',
      fields: [],
      sort: [],
      limit: 10,
    },
    result: { returnedCount: 1, truncated: false },
    reads: {
      "text-sweep-window": [0, 1],
      "universe-rows": [1],
      "hydrate-chunk": [1],
    },
  },
  {
    name: "a text sweep above the cap",
    category: "text-sweep",
    expectedFallback: "candidate-cap-exceeded",
    request: {
      filter: 'title.contains("Bulk")',
      fields: [],
      sort: [],
      limit: 10,
    },
    reads: {
      "text-sweep-window": [651],
      "scan-page": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 100],
    },
  },
  {
    name: "a stopped common-term sweep",
    category: "text-sweep",
    expectedFallback: "candidate-cap-exceeded",
    sweep: true,
    request: {
      filter: 'title.contains("common")',
      fields: [],
      sort: [],
      limit: 10,
    },
    reads: {
      "text-sweep-window": [397, 0, 0, 0, 0],
      "scan-page": [500, 500, 500, 500, 500, 100, 0, 0, 0, 0, 0, 0, 0, 0],
      "hydrate-chunk": [250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 100],
    },
  },
  {
    name: "a text sweep of papers with neighbouring Item IDs",
    category: "text-sweep",
    expectedFallback: null,
    sweep: true,
    request: {
      filter: 'title.contains("newest")',
      fields: [],
      sort: [],
      limit: 10,
    },
    reads: {
      "text-sweep-window": [0, 0, 0, 0, 0, 368, 0, 0, 0, 0],
      "universe-rows": [368],
      "hydrate-chunk": [250, 118],
    },
  },
  {
    name: "a skipped sparse sweep",
    category: "text-sweep",
    expectedFallback: "sparse-library",
    libraries: [SCENARIO_LIBRARIES.personal],
    request: {
      filter: 'title.contains("Exact")',
      fields: [],
      sort: [],
      limit: 10,
    },
    result: { returnedCount: 1, truncated: false },
    reads: { "scan-page": [10, 0], "hydrate-chunk": [9] },
  },
  {
    name: "the Annotation View of a standalone group PDF",
    annotation: true,
    standalone: true,
    request: {
      context: { attachment: "BULKPDF2g2718" },
      filter: "attachment == this.attachment",
      fields: ["text"],
      limit: 10,
    },
    reads: {
      "parent-leaf-candidate-set": [1],
      "parent-child-candidate-set": [2600],
      "annotation-universe-rows": [500, 500, 500, 500, 500, 100],
      "annotation-details": [10],
    },
  },
  {
    name: "a text sweep of one paper that has all the Annotations",
    category: "text-sweep",
    expectedFallback: null,
    annotation: true,
    request: {
      filter: 'item.title.contains("00000")',
      fields: ["text"],
      sort: [],
      limit: 10,
    },
    reads: {
      "text-sweep-window": [1, 0, 0],
      "parent-child-candidate-set": [2600],
      "annotation-universe-rows": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": Array<number>(11).fill(1),
      "annotation-details": [10],
    },
  },
  {
    name: "a text sweep of too many papers for their Annotations",
    category: "text-sweep",
    expectedFallback: "candidate-cap-exceeded",
    annotation: true,
    request: {
      filter: 'item.title.contains("Bulk")',
      fields: ["text"],
      sort: [],
      limit: 10,
    },
    reads: {
      "text-sweep-window": [2 * BULK_CAP + 1],
      "annotation-scan-page": [0, 500, 500, 500, 500, 500, 100],
      "hydrate-chunk": Array<number>(11).fill(1),
      "annotation-details": [10],
    },
  },
  {
    name: "a sweep of the creators of papers",
    expectedFallback: null,
    request: {
      filter: 'creators.filter(value.icontains("lovelace")).length > 0',
      fields: [],
      sort: [],
      limit: 10,
    },
    result: { returnedCount: 0, truncated: false },
    reads: { "creator-sweep-window": [0, 0] },
  },
  {
    name: "Item lastRead sort",
    attachment: true,
    relation: true,
    request: {
      fields: ["lastRead"],
      sort: [{ field: "lastRead", direction: "desc" }],
      limit: 10,
    },
    reads: {
      "scan-page": [500, 500, 500, 500, 500, 100, 0],
      "item-attachments": [...Array<number>(10).fill(250), 100, 10],
    },
  },
  {
    name: "relation-page-budget-exhausted",
    expectedFallback: "relation-page-budget-exhausted",
    bound: true,
    relation: true,
    request: {
      filter: 'annotations.filter(value.type == "highlight").length > 0',
      fields: [],
      sort: [],
      limit: 1,
    },
    result: { returnedCount: 1, truncated: false },
    reads: {
      "annotation-candidate-set": [501, 501, 501, 501, 501, 501, 501, 501],
      "relation-candidate-set": [1, 1, 1, 1, 1, 1, 1, 1],
      "scan-page": [500, 500, 500, 500, 500, 500, 500, 500, 500, 1, 0, 0, 0],
      "item-annotations": [
        ...Array<number>(12).fill(500),
        1,
        ...Array<number>(18).fill(0),
      ],
      "annotation-details": [...Array<number>(24).fill(250), 1],
    },
  },
  {
    name: "parent-page-budget-exhausted",
    expectedFallback: "parent-page-budget-exhausted",
    bound: true,
    attachment: true,
    request: {
      filter: 'item.tags.contains("bulk")',
      fields: ["title"],
      sort: [],
      limit: 1,
    },
    result: { returnedCount: 1, truncated: false },
    reads: {
      "parent-leaf-candidate-set": [4001],
      "attachment-scan-page": [0, 0, 1, 0, 0, 0],
      "hydrate-chunk": [1],
      "attachment-details": [1],
    },
  },
  {
    name: "an Item relation candidate through an Attachment key",
    attachment: true,
    relation: true,
    request: {
      filter: 'attachments.filter(value.key == "ATT22222").length > 0',
      fields: ["title"],
      limit: 10,
    },
    result: { returnedCount: 1, truncated: false },
    reads: {
      "attachment-candidate-set": [1],
      "relation-candidate-set": [1],
      "universe-rows": [1],
      "item-attachments": [1],
      "hydrate-chunk": [1],
    },
  },
  {
    name: "a grouped scan",
    request: { group: "library", fields: ["title"], limit: 10 },
    reads: {
      "scan-page": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [10],
    },
  },
  {
    name: "Attachment Indexed Key list",
    attachment: true,
    request: {
      filter: '["ATT22222g2718", "ATT22223g2718"].contains(indexedKey)',
      fields: ["title"],
      limit: 10,
    },
    reads: {
      "attachment-candidate-set": [2],
      "attachment-universe-rows": [2],
      "attachment-details": [2],
    },
  },
  ...[
    'indexedKey == "ATT22222g2718"',
    'item.indexedKey == "BLK22222g2718"',
    '["BLK22222g2718"].contains(item.indexedKey)',
  ].map((filter) => ({
    name: `Attachment Indexed Key ${filter}`,
    attachment: true,
    request: { filter, fields: ["title"], limit: 10 },
    reads: {
      ...(filter.startsWith("indexedKey")
        ? { "attachment-candidate-set": [1] }
        : {
            "parent-leaf-candidate-set": [1],
            "parent-child-candidate-set": [1],
          }),
      "attachment-universe-rows": [1],
      "attachment-details": [1],
    },
  })),
  {
    name: "Attachment default scan",
    attachment: true,
    request: { fields: ["title"], limit: 10 },
    reads: {
      "attachment-scan-page": [0, 500, 500, 500, 500, 500, 100],
      "attachment-details": [10],
    },
  },
  ...[
    'tags.contains("bulk-fifth")',
    'contentType == "text/html"',
    'linkMode == "linked_url"',
  ].map((filter) => ({
    name: `Attachment candidate ${filter}`,
    attachment: true,
    request: { filter, fields: ["title"], limit: 10 },
    reads: {
      "attachment-universe-rows": [500, 20],
      ...(filter.startsWith("tags")
        ? {
            "attachment-candidate-set": [502, 501, 520],
            "attachment-tags": [250, 250, 20],
            "attachment-details": [10],
          }
        : {
            "attachment-candidate-set": [501, 520],
            "attachment-details": [250, 250, 20, 10],
          }),
    },
  })),
  {
    name: "Attachment key candidate",
    attachment: true,
    request: { filter: 'key == "ATT22222"', fields: ["title"], limit: 10 },
    reads: {
      "attachment-candidate-set": [1],
      "attachment-universe-rows": [1],
      "attachment-details": [1],
    },
  },
  {
    name: "Attachment parent Collection candidate",
    attachment: true,
    request: {
      filter: 'item.collections.contains("Bulk collection")',
      fields: ["title"],
      limit: 10,
    },
    reads: {
      "parent-leaf-candidate-set": [520, 520],
      "parent-child-candidate-set": [500, 1, 500, 20],
      "attachment-universe-rows": [500, 20],
      "hydrate-chunk": [250, 250, 20],
      "attachment-details": [10],
    },
  },
  {
    name: "Attachment cap fallback",
    attachment: true,
    request: {
      filter: 'contentType == "application/pdf"',
      fields: ["title"],
      limit: 10,
    },
    reads: {
      "attachment-candidate-set": [501, 651],
      "attachment-scan-page": [0, 500, 500, 500, 500, 500, 100],
      "attachment-details": [
        250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 100, 10,
      ],
    },
  },

  {
    name: "an Indexed Key list within the candidate cap",
    request: {
      filter: '["BLK22222g2718", "BLK22223g2718"].contains(indexedKey)',
      fields: [],
      limit: 10,
    },
    reads: { "candidate-set": [2], "universe-rows": [2] },
  },
  {
    name: "an Annotation Indexed Key within the candidate cap",
    annotation: true,
    request: {
      filter: 'indexedKey == "ANN22222g2718"',
      fields: ["text"],
      limit: 10,
    },
    result: { returnedCount: 1, truncated: false },
    reads: {
      "annotation-candidate-set": [1],
      "annotation-universe-rows": [1],
      "annotation-details": [1],
    },
  },
  {
    name: "an unlimited Annotation Indexed Key list with its Attachment",
    annotation: true,
    request: {
      filter: '["ANN22222g2718", "ANN22223g2718"].contains(indexedKey)',
      fields: ["text", "attachment.indexedKey"],
      limit: null,
    },
    result: { returnedCount: 2, truncated: false },
    reads: {
      "annotation-candidate-set": [2],
      "annotation-universe-rows": [2],
      "annotation-details": [2],
    },
  },
  ...[
    'item.indexedKey == "BLK22222g2718"',
    '["BULKPDF2g2718"].contains(attachment.indexedKey)',
  ].map((filter) => ({
    name: `the Annotations of a named parent, read with no count of the Library: ${filter}`,
    annotation: true,
    request: { filter, fields: ["text"], limit: 10 },
    reads: {
      "parent-leaf-candidate-set": [1],
      "parent-child-candidate-set": [2600],
      "annotation-universe-rows": [500, 500, 500, 500, 500, 100],
      "annotation-details": [10],
    },
  })),
  {
    name: "a limited scan that hydrates the returned rows only",
    request: {
      fields: ["title"],
      sort: [{ field: "dateModified", direction: "asc" }],
      limit: 10,
    },
    reads: {
      "scan-page": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [10],
    },
  },
  {
    name: "the newest papers of two Libraries by the date added",
    libraries: [SCENARIO_LIBRARIES.personal, BULK_LIBRARY],
    request: {
      fields: ["title"],
      sort: [{ field: "dateAdded", direction: "desc" }],
      limit: 10,
    },
    reads: {
      "top-papers-by-date": [12, 12],
      "universe-rows": [3, 9],
      "hydrate-chunk": [10],
    },
  },
  {
    name: "a page of the newest papers that leaves out a Formula with a mistake",
    request: {
      fields: ["title", "formula.bad", "formula.next"],
      formulas: { bad: "title * 2", next: "date.year + 1" },
      onFormulaFault: "leave-out",
      limit: 10,
    },
    reads: {
      "top-papers-by-date": [11, 11],
      "universe-rows": [11],
      "hydrate-chunk": [10],
    },
  },
  {
    name: "a page of the newest papers that leaves out a Formula with a custom field the source lacks, and a Formula that reads it",
    request: {
      fields: ["title", "formula.missing", "formula.reader", "formula.next"],
      formulas: {
        missing: 'custom["absent"]',
        reader: "formula.missing + 1",
        next: "date.year + 1",
      },
      onFormulaFault: "leave-out",
      limit: 10,
    },
    reads: {
      "top-papers-by-date": [11, 11],
      "universe-rows": [11],
      "hydrate-chunk": [10],
    },
  },
  {
    name: "a limited scan that hydrates every Item for the filter and the sort",
    request: {
      filter: 'title.contains("Bulk")',
      fields: ["title", "tags"],
      sort: byTitle,
      limit: 300,
    },
    reads: {
      "text-sweep-window": [651],
      "scan-page": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [
        250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 100, 250, 250, 50, 50,
      ],
    },
  },
  {
    name: "an unlimited scan that reads Child Notes",
    request: { filter: "notes.length < 2", fields: [], limit: null },
    reads: {
      "scan-page": [500, 500, 500, 500, 500, 100],
      "item-notes": Array<number>(11).fill(0),
    },
  },
  {
    name: "an unlimited scan that only asks if a paper has a Child Note",
    request: { filter: "notes.isEmpty()", fields: [], limit: null },
    reads: {
      "scan-page": [500, 500, 500, 500, 500, 100],
      "nonempty-relation": [0, 0, 0, 0, 0, 0],
    },
  },
  {
    name: "an unlimited scan",
    request: { fields: ["title"], limit: null },
    reads: {
      "scan-page": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 100],
    },
  },
  {
    name: "a candidate set within the cap",
    request: {
      filter: `tags.contains("${BULK_FIFTH_TAG}")`,
      fields: ["title"],
      sort: byTitle,
      limit: null,
    },
    reads: {
      "candidate-set": [501, 520],
      "universe-rows": [500, 20],
      "hydrate-chunk": [250, 250, 250, 250, 20, 20, 250, 250, 20],
    },
  },
  {
    name: "a candidate set above the cap, which falls back to the scan",
    request: {
      filter: `tags.contains("${BULK_TAG}")`,
      fields: [],
      limit: 10,
    },
    reads: {
      "candidate-set": [501, BULK_CAP + 1],
      "scan-page": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 100],
    },
  },
  {
    name: "an any membership plan",
    request: {
      filter: `tags.containsAny("${BULK_FIFTH_TAG}", "unknown-tag")`,
      fields: [],
      limit: 10,
    },
    result: { returnedCount: 10, truncated: true },
    reads: {
      "candidate-set": [501, 520, 0],
      "universe-rows": [500, 20],
      "hydrate-chunk": [250, 250, 20],
    },
  },
  {
    name: "an all membership plan with one set above the cap",
    request: {
      filter: `tags.containsAll(["${BULK_TAG}", "${BULK_FIFTH_TAG}"])`,
      fields: [],
      limit: 10,
    },
    result: { returnedCount: 10, truncated: true },
    reads: {
      "candidate-set": [501, 501, BULK_CAP + 1, 520],
      "universe-rows": [500, 20],
      "hydrate-chunk": [250, 250, 20],
    },
  },
  {
    name: "two candidate sets that && intersects",
    request: {
      filter: `tags.contains("${BULK_FIFTH_TAG}") && key == "BLK22222"`,
      fields: ["title"],
      limit: 10,
    },
    reads: {
      "candidate-set": [501, 1],
      "universe-rows": [1],
      "hydrate-chunk": [1, 1],
    },
  },
  {
    name: "a limited scan of two Libraries",
    libraries: [SCENARIO_LIBRARIES.personal, BULK_LIBRARY],
    request: {
      fields: ["title"],
      sort: [{ field: "dateModified", direction: "asc" }],
      limit: 10,
    },
    reads: {
      "scan-page": [10, 0, 500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [10],
    },
  },
  {
    name: "a candidate set in one Library and the scan in the other",
    libraries: [SCENARIO_LIBRARIES.personal, BULK_LIBRARY],
    request: {
      filter: `tags.contains("to-read") || tags.contains("${BULK_TAG}")`,
      fields: [],
      limit: 10,
    },
    reads: {
      "candidate-set": [3, 0, 0, 501, 0, BULK_CAP + 1],
      "universe-rows": [2],
      "scan-page": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [
        2, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 100,
      ],
    },
  },
  {
    name: "a limited Annotation scan",
    annotation: true,
    request: { fields: ["text"], limit: 10 },
    reads: {
      "annotation-scan-page": [0, 500, 500, 500, 500, 500, 100],
      "annotation-details": [10],
    },
  },
  {
    name: "an Annotation candidate set within the cap",
    annotation: true,
    request: { filter: 'type == "image"', fields: ["text"], limit: 10 },
    reads: {
      "annotation-candidate-set": [520],
      "annotation-universe-rows": [500, 20],
      "annotation-details": [250, 250, 20, 10],
    },
  },
  {
    name: "an Annotation candidate set above the cap",
    annotation: true,
    request: { filter: 'type == "highlight"', fields: ["text"], limit: 10 },
    reads: {
      "annotation-candidate-set": [BULK_CAP + 1],
      "annotation-scan-page": [0, 500, 500, 500, 500, 500, 100],
      "annotation-details": [
        250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 100, 10,
      ],
    },
  },
  {
    name: "an Annotation page with tags",
    annotation: true,
    request: { fields: ["text", "tags"], limit: 10 },
    reads: {
      "annotation-scan-page": [0, 500, 500, 500, 500, 500, 100],
      "annotation-details": [10],
      "annotation-tags": [0],
    },
  },
  {
    name: "an Annotation filter on the sibling Annotations of its Attachment",
    annotation: true,
    request: {
      filter:
        'indexedKey == "ANN22222g2718" && attachment.annotations.length > 0',
      fields: ["text"],
      limit: 10,
    },
    result: { returnedCount: 1, truncated: false },
    reads: {
      "annotation-candidate-set": [1],
      "annotation-universe-rows": [1],
      "attachment-annotations": [500, 500, 500, 500, 500, 100],
      "annotation-details": [1],
    },
  },
  {
    name: "a page of the newest papers that shows the last activity",
    request: { fields: ["title", "lastActivity"], limit: 10 },
    reads: {
      "top-papers-by-date": [11, 11],
      "universe-rows": [11],
      "hydrate-chunk": [10],
      "activity-signals": [10],
    },
  },
  {
    name: "a recent page from the search rows",
    recentRows: true,
    request: {
      fields: ["title", "lastActivity"],
      sort: [{ field: "lastActivity", direction: "desc" }],
      uses: {
        [`${bulkItemKey(0)}g${BULK_LIBRARY.groupID}`]: Temporal.Instant.from(
          "2030-01-01T00:00:00Z",
        ).epochMilliseconds,
        [`${bulkItemKey(1)}g${BULK_LIBRARY.groupID}`]: Temporal.Instant.from(
          "2020-01-01T00:00:00Z",
        ).epochMilliseconds,
      },
      limit: 10,
    },
    reads: {
      "top-papers-by-activity": [11],
      "universe-rows": [11],
      "hydrate-chunk": [10],
      "activity-signals": [10],
    },
  },
  {
    name: "a page of the newest Items that a filter keeps",
    request: {
      filter: 'title.contains("Bulk")',
      fields: ["title"],
      sort: [{ field: "dateModified", direction: "desc" }],
      limit: 10,
      countMode: "at-least",
    },
    reads: {
      "standalone-attachments": [0],
      "universe-rows": [238],
      "hydrate-chunk": [238, 10],
    },
  },
  {
    name: "a search of Items",
    request: { search: "bulk", fields: ["title"], limit: 10 },
    result: { returnedCount: 10, truncated: true },
    reads: {
      "universe-rows": [500, 500, 500, 500],
      "hydrate-chunk": [10],
    },
  },
  {
    name: "a search with a filter, which the rows of the search answer",
    request: {
      search: "bulk",
      filter: `tags.contains("${BULK_FIFTH_TAG}")`,
      fields: ["title"],
      limit: 10,
    },
    result: { returnedCount: 10, truncated: true },
    reads: {
      "candidate-set": [520],
      "universe-rows": [500, 20],
      "hydrate-chunk": [250, 250, 20, 10],
    },
  },
  {
    name: "a search with a tag, which names its papers",
    request: {
      search: `tag:"${BULK_FIFTH_TAG}" bulk`,
      fields: ["title"],
      limit: 10,
    },
    result: { returnedCount: 10, truncated: true },
    reads: {
      "tagged-paper-candidate-set": [520],
      "universe-rows": [500, 20],
      "hydrate-chunk": [10],
    },
  },
  {
    name: "a search that gives no row for an author of the Target Libraries",
    libraries: [SCENARIO_LIBRARIES.personal],
    request: { search: "author:lovelace bulk", fields: ["title"], limit: 10 },
    result: { returnedCount: 0, truncated: false },
    reads: { "paper-creators": [3] },
  },
  {
    name: "a search whose author the index of papers cannot look for",
    request: { search: "author:lovelace bulk", fields: ["title"], limit: 10 },
    namedPapers: null,
    result: { returnedCount: 0, truncated: false },
    reads: {
      "universe-rows": [500, 500, 500, 500, 500, 100],
      "hydrate-chunk": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      "max-creator-id": [1],
      "creator-names": [2],
      "creator-use": [0],
    },
  },
  {
    name: "a search for the papers that cite a paper that no Target Library has",
    request: { search: "cites:nobody2020", fields: ["title"], limit: 10 },
    result: { returnedCount: 0, truncated: false },
    reads: {
      "citation-key-window": [0, 0],
      "named-papers": [0],
      "candidate-set": [0],
    },
  },
  {
    name: "a search of Annotations",
    annotation: true,
    request: { search: "annotation", fields: ["text"], limit: 10 },
    result: { returnedCount: 10, truncated: true },
    reads: {
      "annotation-universe-rows": [500, 500, 500, 500],
      "annotation-details": [10],
    },
  },
  {
    name: "a search that shows the annotations of a paper",
    bound: true,
    request: { search: "annotation", fields: ["matches"], limit: 10 },
    result: { returnedCount: 1, truncated: false },
    reads: { "universe-rows": [1], "annotation-copies": [0] },
  },
];

describe("the plan paths", () => {
  it("run every reader and every fallback of ZotLit Query", () => {
    const readers = new Set([
      ...LOOKUP_READERS,
      ...PLAN_PATHS.flatMap(({ reads }) => Object.keys(reads)),
    ]);
    const fallbacks = new Set(
      PLAN_PATHS.map(({ expectedFallback }) => expectedFallback),
    );
    expect(
      {
        readers: ITEM_QUERY_READERS.filter((reader) => !readers.has(reader)),
        fallbacks: CANDIDATE_FALLBACKS.filter(
          (fallback) => !fallbacks.has(fallback),
        ),
      },
      "Add a plan path to PLAN_PATHS that runs each of these.",
    ).toEqual({ readers: [], fallbacks: [] });
  });

  it.each(PLAN_PATHS.filter((path) => path.expectedFallback !== undefined))(
    "report the expected fallback of $name",
    async ({
      request,
      libraries,
      annotation,
      attachment,
      relation,
      bound,
      sweep,
      recentRows,
      expectedFallback,
    }) => {
      const logs: NonNullable<RunOptions["logs"]> = [];
      resultOf(
        await run(request, {
          libraries,
          annotation,
          attachment,
          relation,
          bound,
          sweep,
          recentRows,
          logs,
        }),
      );
      expect(
        logs.flatMap((log) =>
          "reason" in log.properties ? [log.properties.reason] : [],
        ),
      ).toEqual([expectedFallback]);
    },
  );
});

describe("the Items one statement reads", () => {
  it.each(PLAN_PATHS)(
    "reads at most 500 Item rows in $name",
    async ({
      request,
      libraries,
      reads,
      annotation,
      attachment,
      standalone,
      relation,
      bound,
      sweep,
      recentRows,
      namedPapers,
    }) => {
      const { events, exit } = await run(request, {
        libraries,
        annotation,
        attachment,
        standalone,
        relation,
        bound,
        sweep,
        recentRows,
        namedPapers,
      });
      expect(Exit.isSuccess(exit)).toBe(true);

      const readers = new Set(
        events.flatMap((event) =>
          event.type === "statement" &&
          !LOOKUP_READERS.has(event.statement.reader)
            ? [event.statement.reader]
            : [],
        ),
      );
      const observed = Object.fromEntries(
        [...readers].map((reader) => [reader, itemsRead(events, reader)]),
      );
      expect(observed).toEqual(reads);
      for (const reader of readers) {
        if (reader.endsWith("candidate-set")) continue;
        expect(
          Math.max(0, ...itemsRead(events, reader)),
          reader,
        ).toBeLessThanOrEqual(reader === "text-sweep-window" ? 2_000 : 500);
      }
      expect(
        Math.max(
          0,
          ...itemsRead(
            events,
            attachment
              ? "attachment-candidate-set"
              : annotation
                ? "annotation-candidate-set"
                : "candidate-set",
          ),
        ),
      ).toBeLessThanOrEqual(BULK_CAP + 1);
    },
  );
});

const WINDOWED_READER =
  /(?:scan-page|(?<!annotation-)row-count|top-papers-by-date)$/;

describe("the newest papers that match", () => {
  const CHUNK = 250;
  const PAPERS_OF_OTHER_LIBRARIES = 12;
  const frequent = `tags.contains("${BULK_FIFTH_TAG}")`;
  it.each<{
    name: string;
    request: Request;
    counted: object;
    papersRead: number[];
  }>([
    {
      name: "stop the read at the rows of the limit, and give a lower bound",
      request: { filter: frequent, countMode: "at-least" },
      counted: { matchedCount: 47, matchedAtLeast: true },
      papersRead: [CHUNK - PAPERS_OF_OTHER_LIBRARIES],
    },
    {
      name: "stop the read in the order of the date added too",
      request: {
        filter: frequent,
        sort: [{ field: "dateAdded", direction: "desc" }],
        countMode: "at-least",
      },
      counted: { matchedCount: 49, matchedAtLeast: true },
      papersRead: [246],
    },
    {
      name: "leave the read to the candidate set when few papers match",
      request: { filter: 'key == "BLK22222"', countMode: "at-least" },
      counted: { matchedCount: 1 },
      papersRead: [CHUNK - PAPERS_OF_OTHER_LIBRARIES, 1],
    },
    {
      name: "stop the read at the rows of the limit with no filter too",
      request: { countMode: "at-least" },
      counted: { matchedCount: 238, matchedAtLeast: true },
      papersRead: [CHUNK - PAPERS_OF_OTHER_LIBRARIES],
    },
    {
      name: "are all counted for a caller that asks for the exact number",
      request: { filter: frequent },
      counted: { matchedCount: 520 },
      papersRead: [500, 20],
    },
  ])("$name", async ({ request, counted, papersRead }) => {
    const { db, sqlite } = await database("items");
    const { events, exit } = await runEffect(
      consumeQuery(
        ITEMS,
        { ...request, fields: [], limit: 10, libraries: [BULK_LIBRARY] },
        ({ matchedCount, matchedAtLeast }) =>
          Effect.succeed({
            write: () => Effect.void,
            end: Effect.succeed({
              matchedCount,
              ...(matchedAtLeast && { matchedAtLeast }),
            }),
          }),
      ).pipe(Effect.provideService(ItemQuerySearch, searchModel(sqlite))),
      { client: db },
    );
    expect(exit).toEqual(Exit.succeed(counted));
    expect(itemsRead(events, "universe-rows")).toEqual(papersRead);
  });
});

describe("the Item IDs one statement covers", () => {
  it.each(PLAN_PATHS)(
    "reads at most 2,000 Item IDs in each scan page and row count of $name",
    async ({
      request,
      libraries,
      annotation,
      attachment,
      relation,
      bound,
      sweep,
      recentRows,
    }) => {
      const { events, exit } = await run(request, {
        libraries,
        annotation,
        attachment,
        relation,
        bound,
        sweep,
        recentRows,
      });
      expect(Exit.isSuccess(exit)).toBe(true);

      const windows = events.flatMap((event) =>
        event.type === "statement" &&
        WINDOWED_READER.test(event.statement.reader)
          ? [event.statement]
          : [],
      );
      for (const window of windows) {
        const { reader } = window;
        const afterItemID = boundValue(window, "itemID > ?") as number;
        const throughItemID = boundValue(window, "itemID <= ?") as number;
        expect(typeof afterItemID, reader).toBe("number");
        expect(typeof throughItemID, reader).toBe("number");
        expect(throughItemID - afterItemID, reader).toBeLessThanOrEqual(2_000);
      }
    },
  );
});

describe("the pauses between two chunks", () => {
  it.each(PLAN_PATHS)(
    "pauses between every two statements of $name",
    async ({
      request,
      libraries,
      annotation,
      attachment,
      relation,
      bound,
      sweep,
      recentRows,
    }) => {
      const { events } = await run(request, {
        libraries,
        annotation,
        attachment,
        relation,
        bound,
        sweep,
        recentRows,
      });

      const statements = events.filter((event) => event.type === "statement");
      const withoutPause = events.filter(
        (event, index) =>
          event.type === "statement" && events[index + 1]?.type === "statement",
      );
      expect(statements.length).toBeGreaterThanOrEqual(2);
      expect(withoutPause).toEqual([]);
    },
  );

  it("merges the sorted runs of an unlimited query in steps of the merge step size at most", async () => {
    const request: Request = {
      filter: `tags.contains("${BULK_FIFTH_TAG}")`,
      fields: [],
      sort: byTitle,
      limit: null,
    };
    await run(request);

    const oneStepEach = await run(request, { tuning: { mergeStepSize: 520 } });
    const stepsOf100 = await run(request, { tuning: { mergeStepSize: 100 } });
    const stepsOfOne = await run(request, { tuning: { mergeStepSize: 1 } });

    const rows = Array.from({ length: 520 }, (_, i) => ({
      indexedKey: `${bulkItemKey(i * 5)}g${BULK_LIBRARY.groupID}`,
      values: {},
    }));
    for (const merged of [oneStepEach, stepsOf100, stepsOfOne]) {
      const result = resultOf(merged);
      expect(result).toMatchObject({ returnedCount: 520, truncated: false });
      expect(result.rows).toEqual(rows);
    }
    expect(stepsOf100.pauses - oneStepEach.pauses).toBeGreaterThanOrEqual(9);
    expect(stepsOfOne.pauses - oneStepEach.pauses).toBeGreaterThanOrEqual(1018);
  });
});

describe("the rows a limited query projects", () => {
  it("hydrates the returned rows only, not the row that proves truncation", async () => {
    const limited = await run({
      fields: ["title"],
      sort: [{ field: "dateModified", direction: "desc" }],
      limit: 10,
    });

    const result = resultOf(limited);
    expect(result).toMatchObject({ returnedCount: 10, truncated: true });
    expect(result.rows!.map((row) => row.values.title)).toEqual([
      "Bulk item 02599",
      "Bulk item 02598",
      "Bulk item 02597",
      "Bulk item 02596",
      "Bulk item 02595",
      "Bulk item 02594",
      "Bulk item 02593",
      "Bulk item 02592",
      "Bulk item 02591",
      "Bulk item 02590",
    ]);
    const hydrated = limited.events.flatMap((event) =>
      event.type === "statement" && event.statement.reader === "hydrate-chunk"
        ? event.statement.rows.map((row) => (row as { value: string }).value)
        : [],
    );
    expect(new Set(hydrated)).toEqual(
      new Set(result.rows!.map((row) => row.values.title)),
    );
    expect(hydrated).toHaveLength(10);
  });

  it("hydrates the returned rows of two Libraries only", async () => {
    const libraries = [SCENARIO_LIBRARIES.personal, BULK_LIBRARY];
    const limited = await run(
      { fields: ["title"], sort: byTitle, limit: 4 },
      { libraries },
    );

    const result = resultOf(limited);
    expect(result).toMatchObject({ returnedCount: 4, truncated: true });
    expect(result.rows!.map((row) => row.values.title)).toEqual([
      "A Chapter on Sampling",
      "Alias Conflict",
      "Bulk item 00000",
      "Bulk item 00001",
    ]);
    const projected = limited.events
      .flatMap((event) =>
        event.type === "statement" && event.statement.reader === "hydrate-chunk"
          ? [event.statement.rows as { value: string }[]]
          : [],
      )
      .at(-1)!;
    expect(new Set(projected.map((row) => row.value))).toEqual(
      new Set(result.rows!.map((row) => row.values.title)),
    );
    expect(projected).toHaveLength(4);
  });
});

describe("a cancel request", () => {
  const { personal, group } = SCENARIO_LIBRARIES;
  const tuning = {
    capRatio: 1,
    scanPageSize: 3,
    hydrateChunkSize: 2,
    mergeStepSize: 2,
  };
  const QUERIES: readonly {
    name: string;
    request: Request;
    candidates: boolean;
    libraries?: ItemQueryRequest["libraries"];
  }[] = [
    {
      name: "a limited scan",
      candidates: false,
      request: { fields: ["title", "creators"], sort: byTitle, limit: 4 },
    },
    {
      name: "an unlimited scan with a merge",
      candidates: false,
      request: { fields: ["title"], sort: byTitle, limit: null },
    },
    {
      name: "candidate sets",
      candidates: true,
      request: {
        filter:
          'tags.contains("methods") || collections.contains("Thesis/Methods")',
        fields: ["title", "tags"],
        sort: byTitle,
        limit: null,
      },
    },
    {
      name: "a limited scan of two Libraries",
      candidates: false,
      libraries: [personal, group],
      request: { fields: ["title", "creators"], sort: byTitle, limit: 4 },
    },
    {
      name: "candidate sets of two Libraries",
      candidates: true,
      libraries: [personal, group],
      request: {
        filter: 'tags.contains("to-read") || collections.contains("Methods")',
        fields: ["title", "tags"],
        sort: byTitle,
        limit: null,
      },
    },
  ];

  async function cancelQueryAt(
    { request, libraries = [personal] }: (typeof QUERIES)[number],
    index: number,
  ) {
    const cancelled = await run(request, {
      libraries,
      tuning,
      ...cancelAt(index),
    });
    return { ...cancelled, after: cancelled.events.slice(index + 1) };
  }

  it.each(QUERIES)(
    "starts no statement after a cancel request that comes in a statement of $name",
    async (query) => {
      const { request, candidates, libraries = [personal] } = query;
      const complete = await run(request, { libraries, tuning });
      resultOf(complete);
      expect(itemsRead(complete.events, "candidate-set").length > 0).toBe(
        candidates,
      );
      const statements = complete.events.flatMap((event, index) =>
        event.type === "statement" ? [index] : [],
      );
      expect(statements.length).toBeGreaterThan(8);

      for (const index of statementCheckpoints(complete.events)) {
        const { exit, after } = await cancelQueryAt(query, index);

        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
        expect(after.filter((event) => event.type === "statement")).toEqual([]);
      }
    },
  );

  it.each(QUERIES)(
    "starts no statement after a cancel request in a pause of $name",
    async (query) => {
      const { request, libraries = [personal] } = query;
      const complete = await run(request, { libraries, tuning });
      resultOf(complete);
      expect(
        complete.events.filter((event) => event.type === "pause").length,
      ).toBeGreaterThan(20);
      for (const index of pauseCheckpoints(complete.events)) {
        const { exit, after } = await cancelQueryAt(query, index);
        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
        expect(after.filter((event) => event.type === "statement")).toEqual([]);
        expect(after.length).toBeLessThanOrEqual(1);
      }
    },
  );
});

describe("Annotation projection and active cancellation", () => {
  const paths = PLAN_PATHS.filter((path) => path.annotation);
  it("returns every Annotation candidate across a full universe chunk", async () => {
    const request: Request = {
      filter: 'type == "image"',
      fields: ["text"],
      limit: null,
    };
    const candidates = resultOf(await run(request, { annotation: true }));
    expect(candidates).toMatchObject({ returnedCount: 520, truncated: false });
    const scan = resultOf(
      await run(request, { annotation: true, tuning: { forceScan: true } }),
    );
    expect(candidates).toEqual(scan);
  });
  it.each(paths)(
    "projects only the returned rows in $name",
    async ({ request, result: expected }) => {
      const complete = await run(request, { annotation: true });
      const result = resultOf(complete);
      expect(result).toMatchObject(
        expected ?? { returnedCount: 10, truncated: true },
      );
      const details = complete.events
        .flatMap((event) =>
          event.type === "statement" &&
          event.statement.reader === "annotation-details" &&
          event.statement.rows.some((row) => "text" in (row as object))
            ? [event.statement.rows as { text: string }[]]
            : [],
        )
        .at(-1)!;
      expect(details).toHaveLength(result.returnedCount);
      expect(details.map((row) => row.text)).toEqual(
        result.rows!.map((row) => row.values.text),
      );
    },
  );

  describe.each(paths)("active cancellation in $name", ({ request }) => {
    const options = { annotation: true };
    let checkpoints: Map<string, number>;

    beforeAll(async () => {
      const complete = await run(request, options);
      resultOf(complete);
      checkpoints = new Map<string, number>();
      for (const [index, event] of complete.events.entries()) {
        if (
          event.type === "statement" &&
          event.statement.reader.startsWith("annotation-")
        ) {
          const first = `${event.statement.reader}-first`;
          if (!checkpoints.has(first)) checkpoints.set(first, index);
          checkpoints.set(event.statement.reader, index);
          const pause = complete.events.findIndex(
            (next, nextIndex) => nextIndex > index && next.type === "pause",
          );
          if (pause !== -1)
            checkpoints.set(`${event.statement.reader}-pause`, pause);
        }
      }
      expect(checkpoints.has("annotation-details")).toBe(true);
    });

    it.each(["first", "last", "pause"])(
      "starts no statement after cancellation at each reader's %s checkpoint",
      async (checkpoint) => {
        for (const [name, index] of checkpoints) {
          const role = name.endsWith("-first")
            ? "first"
            : name.endsWith("-pause")
              ? "pause"
              : "last";
          if (role !== checkpoint) continue;
          const cancelled = await run(request, {
            ...options,
            ...cancelAt(index),
          });
          expect(
            Exit.isFailure(cancelled.exit) &&
              Cause.hasInterruptsOnly(cancelled.exit.cause),
          ).toBe(true);
          expect(
            cancelled.events
              .slice(index + 1)
              .filter((event) => event.type === "statement"),
          ).toEqual([]);
        }
      },
    );
  });
});

describe("Attachment active cancellation", () => {
  describe.each(PLAN_PATHS.filter((path) => path.attachment))(
    "active cancellation in $name",
    ({ request, relation, bound }) => {
      const options = { relation, bound, attachment: true };
      let checkpoints: Map<string, number>;

      beforeAll(async () => {
        const complete = await run(request, options);
        resultOf(complete);
        checkpoints = new Map<string, number>();
        for (const [index, event] of complete.events.entries()) {
          if (
            event.type === "statement" &&
            (relation || event.statement.reader.startsWith("attachment-"))
          ) {
            const first = `${event.statement.reader}-first`;
            if (!checkpoints.has(first)) checkpoints.set(first, index);
            checkpoints.set(event.statement.reader, index);
            const pause = complete.events.findIndex(
              (next, nextIndex) => nextIndex > index && next.type === "pause",
            );
            if (pause !== -1)
              checkpoints.set(`${event.statement.reader}-pause`, pause);
          }
        }
        expect(
          checkpoints.has(relation ? "item-attachments" : "attachment-details"),
        ).toBe(true);
      });

      it.each(["first", "last", "pause"])(
        "starts no statement after cancellation at each reader's %s checkpoint",
        async (checkpoint) => {
          for (const [name, index] of checkpoints) {
            const role = name.endsWith("-first")
              ? "first"
              : name.endsWith("-pause")
                ? "pause"
                : "last";
            if (role !== checkpoint) continue;
            const cancelled = await run(request, {
              ...options,
              ...cancelAt(index),
            });
            expect(
              Exit.isFailure(cancelled.exit) &&
                Cause.hasInterruptsOnly(cancelled.exit.cause),
            ).toBe(true);
            expect(
              cancelled.events
                .slice(index + 1)
                .filter((event) => event.type === "statement"),
            ).toEqual([]);
          }
        },
      );
    },
  );
});

it.each([
  {
    dataset: ITEMS,
    field: "attachments",
    reader: "item-attachments",
    chunks: 6,
  },
  {
    dataset: ITEMS,
    field: "annotations",
    reader: "item-annotations",
    chunks: 6,
  },
  {
    dataset: ATTACHMENTS,
    field: "annotations",
    reader: "attachment-annotations",
    chunks: 3,
  },
] as const)(
  "loads only the named Relation List on $dataset.id: $field",
  async ({ dataset, field, reader, chunks }) => {
    const source = await database("relations");
    const request = {
      libraries: [SCENARIO_LIBRARIES.personal],
      fields: [],
      sort: [],
    };
    const tuning = { scanPageSize: 4, hydrateChunkSize: 2 };
    const bare = await runEffect(collectQuery(dataset, request), {
      client: source.db,
      tuning,
    });
    expect(bare.exit._tag).toBe("Success");
    const named = await runEffect(
      collectQuery(dataset, { ...request, filter: `${field}.length >= 0` }),
      { client: source.db, tuning },
    );
    expect(named.exit._tag).toBe("Success");
    const relationReaders = new Set([
      "item-attachments",
      "item-annotations",
      "attachment-annotations",
    ]);
    const reads = (events: readonly RunEvent[]) =>
      events.flatMap((event) =>
        event.type === "statement" &&
        relationReaders.has(event.statement.reader)
          ? [event.statement.reader]
          : [],
      );
    expect(reads(bare.events)).toEqual([]);
    expect(reads(named.events)).toEqual(
      Array.from({ length: chunks }, () => reader),
    );
    expect(
      named.events.flatMap((event) =>
        event.type === "statement" &&
        [
          "attachment-details",
          "annotation-details",
          "annotation-tags",
        ].includes(event.statement.reader)
          ? [event.statement.reader]
          : [],
      ),
    ).toEqual([]);
  },
);

it("reads a mark's sibling list once even when its paper has several hydrate chunks of marks", async () => {
  const { exit, events } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [BULK_LIBRARY],
      filter:
        "annotations.filter(value.attachment.annotations.filter(value.text).length > 0).length > 0",
      fields: [],
      limit: 1,
    }),
    { client: (await database("annotations")).db },
  );
  expect(exit._tag).toBe("Success");
  expect(itemsRead(events, "attachment-annotations")).toEqual([
    ...Array<number>(5).fill(500),
    100,
  ]);
  expect(
    events.filter(
      (event) =>
        event.type === "statement" &&
        event.statement.reader === "annotation-details",
    ),
  ).toHaveLength(11);
}, 30000);

describe("Relation List candidate bounds", () => {
  it.each([
    [{ capRatio: 0, candidateFirstLook: 0 }, 501],
    [{ capRatio: 1 }, 2084],
  ])(
    "bounds matching child pages before the distinct-parent cap (%o)",
    async (tuning, elements) => {
      const query = collectQuery(ITEMS, {
        libraries: [BULK_LIBRARY],
        filter: 'annotations.filter(value.type == "highlight").length > 0',
        fields: [],
        limit: 1,
      });
      const { db } = await database("annotations");
      const actual = await runEffect(query, {
        client: db,
        tuning,
      });
      const scan = await runEffect(query, {
        client: db,
        tuning: { forceScan: true },
      });
      expect(resultOf(actual)).toEqual(resultOf(scan));
      expect(resultOf(actual).returnedCount).toBe(1);
      const pages = itemsRead(actual.events, "annotation-candidate-set");
      expect(pages.length).toBeGreaterThan(0);
      expect(pages.every((size) => size <= 501)).toBe(true);
      expect(pages.reduce((sum, count) => sum + count, 0)).toBe(elements);
      expect(itemsRead(actual.events, "scan-page").length > 0).toBe(
        elements === 501,
      );
    },
  );
  it.each([
    [ITEMS, 'annotations.filter(value.tags.contains("method")).length > 0'],
    [
      ATTACHMENTS,
      '!annotations.filter(value.tags.contains("method")).isEmpty()',
    ],
    [
      ITEMS,
      'attachments.filter(value.annotations.filter(value.tags.contains("method")).length >= 1).length > 0',
    ],
  ] as const)(
    "starts no statement after cancellation in %s %s",
    async (dataset, filter) => {
      const source = await database("relations");
      const query = collectQuery(dataset, {
        libraries: [SCENARIO_LIBRARIES.personal],
        filter,
        fields: [],
        limit: 1,
      });
      const options = {
        client: source.db,
        tuning: { capRatio: 1, hydrateChunkSize: 2 },
      };
      resultOf(await runEffect(query, options));
      const complete = await runEffect(query, options);
      expect(
        itemsRead(complete.events, "relation-candidate-set").length,
      ).toBeGreaterThan(0);
      const checkpoints = new Set([
        ...statementCheckpoints(complete.events),
        ...pauseCheckpoints(complete.events),
      ]);
      for (const index of [...checkpoints].sort((a, b) => a - b)) {
        const cancelled = await runEffect(query, {
          ...options,
          ...cancelAt(index),
        });
        expect(
          Exit.isFailure(cancelled.exit) &&
            Cause.hasInterruptsOnly(cancelled.exit.cause),
        ).toBe(true);
        const after = cancelled.events.slice(index + 1);
        expect(after.filter((event) => event.type === "statement")).toEqual([]);
        expect(after.length).toBeLessThanOrEqual(
          complete.events[index]!.type === "pause" ? 1 : Infinity,
        );
      }
    },
  );

  it("caps distinct parents after mapping more than one chunk of matching marks", async () => {
    const query = collectQuery(ITEMS, {
      libraries: [BULK_LIBRARY],
      filter:
        'attachments.filter(value.annotations.filter(value.type == "highlight").length > 0).length > 0',
      fields: [],
      limit: 10,
    });
    const { db } = await database("annotations");
    const actual = await runEffect(query, { client: db });
    const scan = await runEffect(query, {
      client: db,
      tuning: { forceScan: true },
    });
    expect(resultOf(actual)).toEqual(resultOf(scan));
    expect(resultOf(actual).returnedCount).toBe(1);
    expect(itemsRead(actual.events, "scan-page")).toEqual([]);
    expect(itemsRead(actual.events, "universe-rows")).toEqual([1]);
    expect(itemsRead(actual.events, "relation-candidate-set")).toEqual([
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    ]);
    expect(itemsRead(actual.events, "annotation-candidate-set")).toEqual([
      501, 501, 501, 501, 80,
    ]);
  });

  it("falls back when distinct parent candidates exceed the cap", async () => {
    const request = {
      filter:
        'attachments.filter(value.contentType == "application/pdf").length > 0',
      fields: [],
      limit: 10,
    };
    const actual = await run(request, { attachment: true, relation: true });
    const scan = await run(request, {
      attachment: true,
      relation: true,
      tuning: { forceScan: true },
    });
    expect(resultOf(actual)).toEqual(resultOf(scan));
    expect(itemsRead(actual.events, "scan-page")).toEqual([
      500, 500, 500, 500, 500, 100, 0,
    ]);
    expect(itemsRead(actual.events, "universe-rows")).toEqual([]);
  });

  it("needs no relation hydration when the candidate set proves the filter empty", async () => {
    const actual = await run(
      {
        filter: 'attachments.filter(value.key == "MISSING2").length > 0',
        fields: [],
        limit: 10,
      },
      { attachment: true, relation: true },
    );
    expect(resultOf(actual).returnedCount).toBe(0);
    for (const reader of [
      "scan-page",
      "universe-rows",
      "item-attachments",
      "item-annotations",
      "attachment-annotations",
      "attachment-details",
      "annotation-details",
    ])
      expect(itemsRead(actual.events, reader), reader).toEqual([]);
    expect(itemsRead(actual.events, "attachment-candidate-set")).toEqual([0]);
  });
});

it("reads fewer Attachment rows for a selective Parent Record Tag", async () => {
  const request = {
    fields: [],
    filter: `item.tags.contains("${BULK_FIFTH_TAG}")`,
  };
  const actual = await run(request, { attachment: true });
  const scan = await run(request, {
    attachment: true,
    tuning: { forceScan: true },
  });
  expect(resultOf(actual)).toEqual(resultOf(scan));
  expect(resultOf(actual).returnedCount).toBe(520);
  expect(itemsRead(actual.events, "parent-leaf-candidate-set")).toEqual([
    1040, 1040,
  ]);
  expect(itemsRead(actual.events, "parent-child-candidate-set")).toEqual([
    500, 1, 500, 20, 0,
  ]);
  expect(itemsRead(actual.events, "attachment-scan-page")).toEqual([]);
  expect(
    itemsRead(actual.events, "attachment-universe-rows").reduce(
      (a, b) => a + b,
      0,
    ),
  ).toBeLessThan(
    itemsRead(scan.events, "attachment-scan-page").reduce((a, b) => a + b, 0),
  );
});

it("reads fewer Annotation rows through a selective Parent Record Collection", async () => {
  using source = openScenarioDatabase(connectClient, { annotations: true });
  seedBulkLibrary(source.sqlite, BULK_ITEMS);
  seedBulkAnnotations(source.sqlite, BULK_ITEMS);
  source.sqlite
    .prepare("update items set libraryID = ? where libraryID = ?")
    .run(SCENARIO_LIBRARIES.personal.libraryID, BULK_LIBRARY.libraryID);
  const query = collectQuery(ANNOTATIONS, {
    libraries: [SCENARIO_LIBRARIES.personal],
    fields: [],
    filter: 'item.collections.within("Thesis")',
  });
  const actual = await runEffect(query, { client: source.db });
  const scan = await runEffect(query, {
    client: source.db,
    tuning: { forceScan: true },
  });
  expect(resultOf(actual)).toEqual(resultOf(scan));
  expect(resultOf(actual).returnedCount).toBe(12);
  expect(itemsRead(actual.events, "parent-child-candidate-set")).toEqual([12]);
  expect(itemsRead(actual.events, "annotation-scan-page")).toEqual([]);
  expect(
    itemsRead(actual.events, "annotation-universe-rows").reduce(
      (a, b) => a + b,
      0,
    ),
  ).toBeLessThan(
    itemsRead(scan.events, "annotation-scan-page").reduce((a, b) => a + b, 0),
  );
});

it("scans nested Parent Record keys without candidate reads", async () => {
  const request = { fields: [], filter: 'attachment.item.key == "BLK22222"' };
  const actual = await run(request, { annotation: true });
  const scan = await run(request, {
    annotation: true,
    tuning: { forceScan: true },
  });
  expect(resultOf(actual)).toEqual(resultOf(scan));
  expect(resultOf(actual).returnedCount).toBe(BULK_ITEMS);
  for (const reader of [
    "candidate-set",
    "attachment-candidate-set",
    "annotation-candidate-set",
    "relation-candidate-set",
  ])
    expect(itemsRead(actual.events, reader)).toEqual([]);
  expect(
    itemsRead(actual.events, "annotation-scan-page").length,
  ).toBeGreaterThan(0);
});

describe.each(PLAN_PATHS.filter((path) => path.category === "text-sweep"))(
  "text sweep fallback and cancellation: $name",
  ({ request, libraries, sweep, annotation, result: expected }) => {
    const source = { libraries, sweep, annotation };
    it("keeps the forced-scan result", async () => {
      const complete = await run(request, source);
      expect(resultOf(complete)).toMatchObject(
        expected ?? { returnedCount: 10, truncated: true },
      );
      expect(resultOf(complete)).toEqual(
        resultOf(
          await run(request, { ...source, tuning: { forceScan: true } }),
        ),
      );
      expect(
        itemsRead(complete.events, "text-sweep-window").reduce(
          (a, b) => a + b,
          0,
        ),
      ).toBeLessThanOrEqual(
        sweep ? BULK_CAP - 1 : (annotation ? 2 : 1) * BULK_CAP + 1,
      );
    });
    it("starts no statement after cancellation at a statement or pause", async () => {
      const complete = await run(request, source);
      resultOf(complete);
      for (const index of [
        ...statementCheckpoints(complete.events),
        ...pauseCheckpoints(complete.events),
      ]) {
        const cancelled = await run(request, {
          ...source,
          ...cancelAt(index),
        });
        expect(
          Exit.isFailure(cancelled.exit) &&
            Cause.hasInterruptsOnly(cancelled.exit.cause),
        ).toBe(true);
        expect(
          cancelled.events
            .slice(index + 1)
            .filter((event) => event.type === "statement"),
        ).toEqual([]);
      }
    });
  },
);
