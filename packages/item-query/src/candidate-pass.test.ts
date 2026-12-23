import { Effect, Exit } from "effect";
import { beforeEach, expect, it } from "vitest";

import {
  BULK_LIBRARY,
  openScenarioDatabase,
  seedBulkAnnotations,
  seedBulkAttachments,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { CapturedLog } from "./__fixtures__/test-helpers.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import { runCandidatePass } from "./candidate-pass.ts";
import { lowerItemCandidate } from "./candidate-plan.ts";
import type { CandidateDataset } from "./dataset.ts";
import { planFilter } from "./filter-plan.ts";
import { ANNOTATIONS, ATTACHMENTS, collectQuery, ITEMS } from "./index.ts";
import { PRODUCTION_TUNING } from "./tuning.ts";

const logs: CapturedLog[] = [];
beforeEach(() => {
  logs.length = 0;
});

const idsTo = (last: number, first = 1) =>
  Array.from({ length: last - first + 1 }, (_, i) => first + i);

function fake(
  count: number,
  ids: readonly number[],
  id: "items" | "attachments" | "annotations" = "items",
) {
  const reads: number[] = [];
  const limits: number[] = [];
  const dataset: CandidateDataset = {
    id,
    lowerCandidate: (node) =>
      node.kind === "method" &&
      node.name === "contains" &&
      node.subject.kind === "field" &&
      node.subject.name === "tags" &&
      node.args[0]?.kind === "literal" &&
      typeof node.args[0].value === "string"
        ? { kind: "key", value: node.args[0].value }
        : null,
    readCandidate: ({ libraryID, limit, afterItemID = 0 }) =>
      Effect.sync(() => {
        reads.push(libraryID);
        limits.push(limit);
        return ids.filter((id) => id > afterItemID).slice(0, limit);
      }),
    readRowCount: () => Effect.succeed(count),
    candidateParents: [],
    candidateRelations: {},
    filterField: (name) =>
      name === "tags"
        ? {
            filterable: true,
            needs: {},
            value: { type: "list", read: () => [] },
          }
        : undefined,
  };
  return { dataset, reads, limits };
}

it.each(["items", "attachments", "annotations"] as const)(
  "uses a small candidate set with no row count and logs the %s decision",
  async (id) => {
    const { dataset: counted, reads } = fake(12, [1, 2, 3, 4], id);
    const dataset: CandidateDataset = {
      ...counted,
      readRowCount: () =>
        cannotFail(
          "A small candidate set counts no rows of the Library",
          "Unexpected count",
        ),
    };
    const filter = planFilter('tags.contains("selected")');
    if ("kind" in filter) throw new Error("Invalid test filter");
    const run = await runEffect(
      runCandidatePass({
        dataset,
        filter: filter.root,
        library: { libraryID: 1, groupID: null },
        sources: {
          candidateContext: (library) => ({
            library,
            vocabulary: null,
            collectionPaths: undefined,
          }),
        },
        tuning: PRODUCTION_TUNING,
      }),
      { logs },
    );
    expect(run.exit).toEqual(Exit.succeed(new Set([1, 2, 3, 4])));
    expect(reads).toEqual([1]);
    expect(logs[0]?.message).toBe(
      "ZotLit Query uses {plan} for {dataset} in Library {libraryID}",
    );
    expect(logs[0]?.properties).toEqual({
      dataset: dataset.id,
      libraryID: 1,
      groupID: null,
      plan: "candidates",
      candidateCount: 4,
      candidateCap: 500,
      reason: null,
    });
  },
);

async function choose(
  dataset: CandidateDataset,
  text?: string,
  {
    forceScan = false,
    capRatio = PRODUCTION_TUNING.capRatio,
    libraryID = 1,
    relationPageBudget = PRODUCTION_TUNING.relationPageBudget,
    budgetBytes,
  }: Partial<
    Pick<
      typeof PRODUCTION_TUNING,
      "forceScan" | "capRatio" | "relationPageBudget"
    >
  > & { libraryID?: number; budgetBytes?: number } = {},
) {
  const filter = text === undefined ? undefined : planFilter(text);
  if (filter && !("root" in filter)) throw new Error("Invalid test filter");
  const run = await runEffect(
    runCandidatePass({
      dataset,
      filter: filter?.root,
      library: { libraryID, groupID: libraryID === 1 ? null : 9 },
      sources: {
        candidateContext: (library) => ({
          library,
          vocabulary: null,
          collectionPaths: undefined,
        }),
      },
      tuning: { ...PRODUCTION_TUNING, forceScan, capRatio, relationPageBudget },
    }),
    { logs, budgetBytes },
  );
  if (run.exit._tag === "Failure") throw new Error(String(run.exit.cause));
  return run.exit.value;
}

it.each([
  { size: 500, readLimits: [501], plan: "candidates", cap: 500 },
  { size: 501, readLimits: [501, 1001], plan: "candidates", cap: 1000 },
  { size: 1000, readLimits: [501, 1001], plan: "candidates", cap: 1000 },
  { size: 1001, readLimits: [501, 1001], plan: "scan", cap: 1000 },
])(
  "reads $size candidates of 4,000 rows with the limits $readLimits",
  async ({ size, readLimits, plan, cap }) => {
    const { dataset, limits } = fake(4000, idsTo(size));
    const used = plan === "candidates";
    expect(await choose(dataset, 'tags.contains("selected")')).toEqual(
      used ? new Set(idsTo(size)) : null,
    );
    expect(limits).toEqual(readLimits);
    expect(logs[0]?.properties).toEqual({
      dataset: dataset.id,
      libraryID: 1,
      groupID: null,
      plan,
      candidateCount: used ? size : null,
      candidateCap: cap,
      reason: used ? null : "candidate-cap-exceeded",
    });
  },
);

it.each([
  { text: 'tags.contains("table")', counts: 1 },
  { text: 'tags.contains("table") || tags.contains("index")', counts: 1 },
  { text: 'tags.contains("table") && tags.contains("index")', counts: 0 },
])(
  "counts the rows $counts times for $text when the reads of a leaf cost more than the count",
  async ({ text, counts }) => {
    const { dataset, limits } = fake(4000, [1, 2, 3]);
    let counted = 0;
    expect(
      await choose(
        {
          ...dataset,
          countsFirst: (leaf) => "value" in leaf && leaf.value === "table",
          readRowCount: () => Effect.sync(() => (counted++, 4000)),
        },
        text,
      ),
    ).toEqual(new Set([1, 2, 3]));
    expect(counted).toBe(counts);
    expect(new Set(limits)).toEqual(new Set([counts === 1 ? 1001 : 501]));
  },
);

it("reads no candidates again when the cap of the Library is no larger", async () => {
  const { dataset, limits } = fake(2000, idsTo(501));
  expect(await choose(dataset, 'tags.contains("selected")')).toBeNull();
  expect(limits).toEqual([501]);
});

it("chooses separately for two Target Libraries of different sizes", async () => {
  const { dataset } = fake(0, idsTo(900));
  const libraries = {
    ...dataset,
    readRowCount: (id: number) => Effect.succeed(id === 1 ? 4000 : 3200),
  };
  expect(
    await choose(libraries, 'tags.contains("selected")', { libraryID: 1 }),
  ).toEqual(new Set(idsTo(900)));
  expect(
    await choose(libraries, 'tags.contains("selected")', { libraryID: 2 }),
  ).toBeNull();
  expect(logs.map((log) => log.properties)).toEqual([
    {
      dataset: "items",
      libraryID: 1,
      groupID: null,
      plan: "candidates",
      candidateCount: 900,
      candidateCap: 1000,
      reason: null,
    },
    {
      dataset: "items",
      libraryID: 2,
      groupID: 9,
      plan: "scan",
      candidateCount: null,
      candidateCap: 800,
      reason: "candidate-cap-exceeded",
    },
  ]);
});

it.each([
  [undefined, false, "no-filter"],
  ['tags.contains("selected")', true, "forced-scan"],
  ['title == "text"', false, "unsupported-filter"],
  ['tags.contains("selected") || title == "text"', false, "unsupported-filter"],
  ['if(tags.contains("selected"), true, false)', false, "unsupported-filter"],
  [
    'attachments.filter(if(value.tags.contains("selected"), true, false)).length > 0',
    false,
    "unsupported-filter",
  ],
  [
    "attachments.filter(number(value.key) == 1).length > 0",
    false,
    "unsupported-filter",
  ],
] as const)(
  "scans without candidate reads for %s",
  async (text, forceScan, reason) => {
    const { dataset, reads } = fake(12, [1]);
    const root: CandidateDataset = {
      ...dataset,
      candidateRelations: {
        attachments: {
          dataset: () => dataset,
          readParents: () =>
            cannotFail(
              "A scan without candidate reads reads no relation parents",
              "Unexpected relation read",
            ),
        },
      },
      readRowCount: () =>
        cannotFail(
          "A scan without candidate reads counts no rows",
          "Unexpected count",
        ),
    };
    expect(await choose(root, text, { forceScan })).toBeNull();
    expect(reads).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      category: ["zotlit", "item-query"],
      level: "Debug",
      message: "ZotLit Query uses {plan} for {dataset} in Library {libraryID}",
      properties: {
        libraryID: 1,
        groupID: null,
        plan: "scan",
        candidateCount: null,
        candidateCap: null,
        reason,
      },
    });
  },
);

const KEYS = ["ABCD2345", "BCDF2345", "CDFG2345", "DFGH2345"];

function byKeys(
  ids: number[],
  readRowCount?: CandidateDataset["readRowCount"],
) {
  const { dataset, limits } = fake(12, ids);
  const counts: number[] = [];
  return {
    dataset: {
      ...dataset,
      lowerCandidate: lowerItemCandidate,
      readRowCount:
        readRowCount ??
        (() =>
          cannotFail(
            "A selection by Indexed Keys counts no rows of the Library",
            "Unexpected count",
          )),
    } satisfies CandidateDataset,
    limits,
    counts,
  };
}

it.each([
  {
    text: `${JSON.stringify(KEYS)}.contains(indexedKey)`,
    ids: [1, 2, 3, 4],
    cap: 4,
    readLimits: [5],
  },
  {
    text: `${JSON.stringify(KEYS.slice(0, 2))}.contains(indexedKey) && tags.contains("selected")`,
    ids: [1, 2],
    cap: 2,
    readLimits: [3, 3],
  },
])(
  "reads $text by its keys with no row count, also above the cap of 25 percent",
  async ({ text, ids, cap, readLimits }) => {
    const { dataset, limits } = byKeys([...ids]);
    expect(await choose(dataset, text)).toEqual(new Set(ids));
    expect(limits).toEqual(readLimits);
    expect(logs[0]?.properties).toEqual({
      dataset: "items",
      libraryID: 1,
      groupID: null,
      plan: "candidates",
      candidateCount: ids.length,
      candidateCap: cap,
      reason: null,
    });
  },
);

it("counts the rows for more Indexed Keys than the read budget holds", async () => {
  const counted: number[] = [];
  const { dataset } = byKeys([1, 2, 3, 4], (libraryID) =>
    Effect.sync(() => {
      counted.push(libraryID);
      return 12;
    }),
  );
  expect(
    await choose(dataset, `${JSON.stringify(KEYS)}.contains(indexedKey)`, {
      budgetBytes: 3 * 512,
    }),
  ).toBeNull();
  expect(counted).toEqual([1]);
  expect(logs[0]?.properties).toMatchObject({
    plan: "scan",
    candidateCap: 3,
    reason: "candidate-cap-exceeded",
  });
});

it("uses an empty candidate set without scanning", async () => {
  const { dataset } = fake(0, []);
  expect(await choose(dataset, 'tags.contains("selected")')).toEqual(new Set());
  expect(logs[0]?.properties).toMatchObject({
    plan: "candidates",
    candidateCount: 0,
    reason: null,
  });
});

it.each([
  {
    operator: "||",
    left: idsTo(600),
    right: idsTo(1000, 400),
    expected: idsTo(1000),
  },
  {
    operator: "||",
    left: idsTo(600),
    right: idsTo(1001, 400),
    expected: null,
  },
  { operator: "&&", left: idsTo(1001), right: [2], expected: [2] },
  {
    operator: "&&",
    left: idsTo(400),
    right: idsTo(800, 400),
    expected: [400],
  },
])(
  "caps composed candidate sets for $left.length $operator $right.length",
  async ({ operator, left, right, expected }) => {
    const { dataset } = fake(4000, []);
    const composed: CandidateDataset = {
      ...dataset,
      readCandidate: ({ leaf, limit }) =>
        Effect.succeed(
          [...("value" in leaf && leaf.value === "left" ? left : right)].slice(
            0,
            limit,
          ),
        ),
    };
    expect(
      await choose(
        composed,
        `tags.contains("left") ${operator} tags.contains("right")`,
      ),
    ).toEqual(expected === null ? null : new Set(expected));
    expect(logs[0]?.properties).toMatchObject({
      plan: expected === null ? "scan" : "candidates",
      reason: expected === null ? "candidate-cap-exceeded" : null,
    });
  },
);

it("uses a Relation List candidate through the fake descriptor's reader", async () => {
  const { dataset, reads } = fake(12, [1, 2, 3]);
  const parentReads: (readonly number[])[] = [];
  const root: CandidateDataset = {
    ...dataset,
    candidateRelations: {
      attachments: {
        dataset: () => dataset,
        readParents: ({ itemIDs }) =>
          Effect.sync(() => {
            parentReads.push(itemIDs);
            return itemIDs.map((id) => (id < 3 ? 7 : 9));
          }),
      },
    },
  };
  expect(
    await choose(
      root,
      'attachments.filter(value.tags.contains("selected")).length > 0',
    ),
  ).toEqual(new Set([7, 9]));
  expect(reads).toEqual([1]);
  expect(parentReads).toEqual([[1, 2, 3]]);
  expect(logs[0]?.properties).toMatchObject({
    plan: "candidates",
    candidateCount: 2,
    reason: null,
  });
});

it("scans when a Relation List exhausts its element page budget", async () => {
  const { dataset, reads } = fake(
    12,
    Array.from({ length: 10_000 }, (_, i) => i + 1),
  );
  const root: CandidateDataset = {
    ...dataset,
    candidateRelations: {
      attachments: {
        dataset: () => dataset,
        readParents: () => Effect.succeed([7]),
      },
    },
  };
  expect(
    await choose(
      root,
      'attachments.filter(value.tags.contains("selected")).length > 0',
    ),
  ).toBeNull();
  expect(reads).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
  expect(logs[0]?.properties).toMatchObject({
    plan: "scan",
    candidateCount: null,
    reason: "relation-page-budget-exhausted",
  });
});

it.each([
  { elements: 499, parents: [7], budget: 1, expected: [7], reason: null },
  {
    elements: 500,
    parents: [7],
    budget: 1,
    expected: [7],
    reason: null,
  },
  {
    elements: 501,
    parents: [7],
    budget: 1,
    expected: null,
    reason: "relation-page-budget-exhausted",
  },
  { elements: 500, parents: [7], budget: 2, expected: [7], reason: null },
  { elements: 501, parents: [7], budget: 2, expected: [7], reason: null },
  {
    elements: 500,
    parents: idsTo(501),
    budget: 1,
    expected: null,
    reason: "candidate-cap-exceeded",
  },
])(
  "keeps completeness at the Relation List budget boundary: $elements elements, $budget pages",
  async ({ elements, parents, budget, expected, reason }) => {
    const { dataset } = fake(
      12,
      Array.from({ length: elements }, (_, i) => i + 1),
    );
    const root: CandidateDataset = {
      ...dataset,
      candidateRelations: {
        attachments: {
          dataset: () => dataset,
          readParents: () => Effect.succeed(parents),
        },
      },
    };
    expect(
      await choose(
        root,
        'attachments.filter(value.tags.contains("selected")).length > 0',
        { relationPageBudget: budget },
      ),
    ).toEqual(expected === null ? null : new Set(expected));
    expect(logs[0]?.properties).toMatchObject({ reason });
  },
);

it.each([
  {
    operator: "||",
    direct: [7],
    relationFirst: true,
    expected: null,
    reason: "relation-page-budget-exhausted",
  },
  {
    operator: "&&",
    direct: [7],
    relationFirst: true,
    expected: [7],
    reason: null,
  },
  {
    operator: "&&",
    direct: [],
    relationFirst: true,
    expected: [],
    reason: null,
  },
  {
    operator: "&&",
    direct: idsTo(501),
    relationFirst: true,
    expected: null,
    reason: "candidate-cap-exceeded",
  },
  {
    operator: "&&",
    direct: idsTo(501),
    relationFirst: false,
    expected: null,
    reason: "candidate-cap-exceeded",
  },
  {
    operator: "||",
    direct: idsTo(501),
    relationFirst: false,
    expected: null,
    reason: "candidate-cap-exceeded",
  },
])(
  "combines an exhausted Relation List branch with $operator, relation first: $relationFirst, direct: $direct.length",
  async ({ operator, direct, relationFirst, expected, reason }) => {
    const element = fake(
      12,
      Array.from({ length: 10_000 }, (_, i) => i + 1),
    );
    const root: CandidateDataset = {
      ...fake(12, direct).dataset,
      candidateRelations: {
        attachments: {
          dataset: () => element.dataset,
          readParents: () => Effect.succeed([7]),
        },
      },
    };
    const relation =
      'attachments.filter(value.tags.contains("selected")).length > 0';
    const parts = [relation, 'tags.contains("direct")'];
    if (!relationFirst) parts.reverse();
    expect(await choose(root, parts.join(` ${operator} `))).toEqual(
      expected === null ? null : new Set(expected),
    );
    expect(logs[0]?.properties).toMatchObject({ reason });
  },
);

it.each([false, true])(
  "logs a Parent Record page budget outcome (exhausted: %s)",
  async (exhausted) => {
    const { ATTACHMENTS } = await import("./query-attachments.ts");
    const { ATTACHMENT_ENGINE } = await import("./dataset-engines.ts");
    const parent = fake(40_000, []);
    const reads: { budget: number; limit: number }[] = [];
    const dataset: CandidateDataset = {
      ...parent.dataset,
      id: "attachments",
      candidateParents: ATTACHMENT_ENGINE.candidateParents,
      candidateRelations: {
        item: {
          dataset: () => parent.dataset,
          readChildren: ({ budget, limit }) =>
            Effect.sync(() => {
              reads.push({ budget, limit });
              return {
                itemIDs: [7],
                exhausted,
              };
            }),
        },
      },
    };
    const filter = ATTACHMENTS.planFilter('item.tags.contains("selected")');
    if ("kind" in filter) throw new Error("Invalid test filter");
    const run = await runEffect(
      runCandidatePass({
        dataset,
        filter: filter.root,
        library: { libraryID: 1, groupID: null },
        sources: {
          candidateContext: (library) => ({
            library,
            vocabulary: null,
            collectionPaths: undefined,
          }),
        },
        tuning: PRODUCTION_TUNING,
      }),
      { logs },
    );
    if (!Exit.isSuccess(run.exit)) throw new Error(String(run.exit.cause));
    expect(run.exit.value === null).toBe(exhausted);
    expect(reads).toEqual([{ budget: 4000, limit: 501 }]);
    expect(logs[0]?.properties).toMatchObject({
      reason: exhausted ? "parent-page-budget-exhausted" : null,
    });
  },
);

it("preserves the local candidate read limit for a cap ratio above one", async () => {
  const { dataset, limits } = fake(600, idsTo(600));
  expect(
    await choose(dataset, 'tags.contains("selected")', { capRatio: 2 }),
  ).toEqual(new Set(idsTo(600)));
  expect(limits).toEqual([501, 1201]);
  expect(logs[0]?.properties).toMatchObject({
    candidateCap: 1200,
    plan: "candidates",
  });
});

it.each([32, 64, 128])(
  "preserves candidate IDs as the online read cap grows at %i MiB",
  async (mib) => {
    const { dataset, limits } = fake(2_000_000, idsTo(501));
    const budgetBytes = mib * 1024 ** 2;
    expect(
      await choose(dataset, 'tags.contains("selected")', {
        budgetBytes,
        capRatio: 1,
      }),
    ).toEqual(new Set(idsTo(501)));
    expect(limits).toEqual([501, Math.floor(budgetBytes / 512) + 1]);
  },
);

it.each(
  [
    { dataset: ITEMS, prefix: "BLK" },
    { dataset: ATTACHMENTS, prefix: "ATT" },
    { dataset: ANNOTATIONS, prefix: "ANN" },
  ].flatMap((source) => [499, 500, 501].map((size) => ({ ...source, size }))),
)(
  "gives the $dataset.id of the scan for $size candidates",
  async ({ dataset, prefix, size }) => {
    using scenario = openScenarioDatabase(connectClient);
    seedBulkLibrary(scenario.sqlite, 600);
    seedBulkAttachments(scenario.sqlite, 600);
    seedBulkAnnotations(scenario.sqlite, 600);
    scenario.sqlite.exec("insert into tags (name) values ('boundary')");
    scenario.sqlite
      .prepare(
        `insert into itemTags (itemID, tagID, type)
         select itemID, (select tagID from tags where name = 'boundary'), 0
         from items where libraryID = ? and key like ? order by itemID limit ?`,
      )
      .run(BULK_LIBRARY.libraryID, `${prefix}%`, size);
    const read = async (tuning: Partial<typeof PRODUCTION_TUNING>) => {
      const { exit } = await runEffect(
        collectQuery(dataset, {
          libraries: [BULK_LIBRARY],
          filter: 'tags.contains("boundary")',
          fields: ["key"],
          limit: null,
        }),
        { client: scenario.db, logs, tuning },
      );
      if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
      return exit.value;
    };
    const scan = await read({ forceScan: true });
    expect(scan.returnedCount).toBe(size);
    expect(await read({})).toEqual(scan);
    expect(await read({ capRatio: 1 })).toEqual(scan);
    expect(
      logs.flatMap(({ properties }) =>
        "candidateCount" in properties ? [properties.candidateCount] : [],
      ),
    ).toEqual([null, size > 500 ? null : size, size]);
  },
);
