import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";
import { afterAll, beforeAll } from "vitest";

import { regex } from "@zotlit/config/regex";
import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import {
  readCollectionPaths,
  readFieldVocabulary,
} from "@zotlit/db/item-query";

import { ATTACHMENT_SCENARIO_QUERIES } from "./__fixtures__/attachment-scenario-queries.ts";
import { readersOfQuery } from "./__fixtures__/library-page.ts";
import {
  PAGED_MARK_QUERIES,
  seedPagedMarks,
} from "./__fixtures__/paged-marks.ts";
import {
  RELATION_SCENARIO_QUERIES,
  SHORT_FORM_PAIRS,
} from "./__fixtures__/relation-scenario-queries.ts";
import type { ScenarioQuery } from "./__fixtures__/scenario-queries.ts";
import {
  FILTERS,
  PINNED_FILTERS,
  SCENARIO_QUERIES,
} from "./__fixtures__/scenario-queries.ts";
import { searchModel } from "./__fixtures__/search-model.ts";
import type { RunOptions } from "./__fixtures__/test-helpers.ts";
import { runEffect } from "./__fixtures__/test-helpers.ts";
import type { CandidatePlan } from "./candidate-plan.ts";
import { LOWERINGS, planCandidates } from "./candidate-plan.ts";
import {
  GLOBAL_FUNCTION_NAMES,
  METHOD_NAMES,
  PROPERTY_NAMES,
} from "./filter-functions.ts";
import type { ItemQueryRequest } from "./index.ts";
import {
  ATTACHMENTS,
  AttachmentFileResolver,
  collectQuery,
  ItemQuerySearch,
  ITEMS,
} from "./index.ts";
import { ItemQueryScheduler } from "./scheduler.ts";

type Tuning = NonNullable<RunOptions["tuning"]>;

const FORCED_SCAN: Tuning = { forceScan: true };

/** The filters that predate FILTER_MATCHES and still have no matches there: each new filter pins its matches. */
const FILTERS_WITHOUT_MATCHES = 266;

const PLANS: readonly { name: string; tuning: Tuning }[] = [
  { name: "the default plan", tuning: {} },
  { name: "every candidate set within the cap", tuning: { capRatio: 1 } },
  { name: "a cap of one Item", tuning: { capRatio: 0.1 } },
  { name: "caps of five Items and of one Item", tuning: { capRatio: 0.34 } },
  {
    name: "chunks of one Item",
    tuning: { scanPageSize: 1, hydrateChunkSize: 1, mergeStepSize: 1 },
  },
  {
    name: "pages of three and chunks of two Items, every set within the cap",
    tuning: {
      capRatio: 1,
      scanPageSize: 3,
      hydrateChunkSize: 2,
      mergeStepSize: 2,
    },
  },
  {
    name: "a hydrate chunk above the page size",
    tuning: { scanPageSize: 2, hydrateChunkSize: 5, mergeStepSize: 3 },
  },
  {
    name: "a walk of the newest papers that stops early or gives up",
    tuning: {
      newestPapersPerMatch: 1,
      newestPapersMax: 5,
      hydrateChunkSize: 1,
    },
  },
  {
    name: "the forced scan in pages of four Items",
    tuning: {
      forceScan: true,
      scanPageSize: 4,
      hydrateChunkSize: 3,
      mergeStepSize: 1,
    },
  },
];

const PAUSE_METHODS: readonly {
  name: string;
  scheduler: () => ItemQueryScheduler;
}[] = [
  {
    name: "a MessageChannel pause after several operations",
    scheduler: () => {
      let ticks = 0;
      return new ItemQueryScheduler({ budgetMs: 10, now: () => ticks++ });
    },
  },
  {
    name: "no pause",
    scheduler: () => new ItemQueryScheduler({ budgetMs: Infinity }),
  },
  {
    name: "a setImmediate pause after every operation",
    scheduler: () => {
      let ticks = 0;
      return new ItemQueryScheduler({
        budgetMs: 3,
        now: () => ticks++,
        pause: (resume) => {
          const timer = setImmediate(resume);
          return () => clearImmediate(timer);
        },
      });
    },
  },
];
const PAUSE_METHOD_TUNING: Tuning = {
  capRatio: 1,
  scanPageSize: 3,
  hydrateChunkSize: 2,
  mergeStepSize: 2,
};

const databases = new DisposableStack();
let scenario: ScenarioDatabase<NodeDatabaseClient>;

beforeAll(() => {
  scenario = databases.use(openScenarioDatabase(connectClient));
});

afterAll(() => {
  databases.dispose();
});

let annotated: ScenarioDatabase<NodeDatabaseClient> | undefined;

const annotatedScenario = (): ScenarioDatabase<NodeDatabaseClient> =>
  (annotated ??= databases.use(
    openScenarioDatabase(connectClient, { annotations: true }),
  ));

async function outcome(
  query: ScenarioQuery,
  tuning: Tuning,
  on: {
    database?: ScenarioDatabase<NodeDatabaseClient>;
    scheduler?: ItemQueryScheduler;
  } = {},
): Promise<unknown> {
  const {
    database = scenario,
    scheduler = new ItemQueryScheduler({ budgetMs: Infinity }),
  } = on;
  const request: ItemQueryRequest = {
    ...query.request,
    libraries: query.libraries.map((name) => SCENARIO_LIBRARIES[name]),
  };
  const { exit } = await runEffect(
    collectQuery(ITEMS, request).pipe(
      Effect.provideService(ItemQuerySearch, searchModel(database.sqlite)),
    ),
    {
      client: database.db,
      now: query.now,
      timeZone: query.timeZone,
      tuning,
      scheduler,
    },
  );
  if (Exit.isSuccess(exit)) return wire({ result: exit.value });
  const error = Cause.findErrorOption(exit.cause);
  if (error._tag === "None") throw new Error(String(exit.cause));
  return wire({
    failure:
      error.value._tag === "ItemQueryError"
        ? { fault: error.value.fault, location: error.value.location }
        : error.value,
  });
}

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

async function expectParity(query: ScenarioQuery): Promise<unknown> {
  const oracle = await outcome(query, FORCED_SCAN);
  for (const plan of PLANS) {
    expect(
      await outcome(query, plan.tuning),
      `${query.name}: ${plan.name} differs from the forced scan.`,
    ).toEqual(oracle);
  }
  return oracle;
}

const highest = process.env.ZOTLIT_SCENARIO_LAYOUT !== "lowest";
const BOUNDARY_FILTERS = [
  'tags.contains("methods")',
  'key == "ART2FULL"',
  'publicationTitle == "Handbook of Methods"',
  'collections.contains("Thesis/Methods")',
  'collections.within("Thesis")',
  'tags.contains("to-read") && tags.contains("methods")',
  'tags.contains("tie") || tags.contains("methods")',
  'tags.containsAny("tie", "methods")',
  'tags.containsAll(["to-read", "methods"])',
  'collections.containsAny("Thesis/Methods", "Teaching/Methods")',
  'collections.containsAll(["Thesis", "Thesis/Methods"])',
  'tags.contains("eclair") || key == "RPT2NDTE"',
];
const LOWEST_REQUESTS = [
  "no filter, defaults",
  "no filter, every relation, tie-heavy sort",
  "no filter, both Libraries, every relation, tie-heavy sort",
  "Tag filter, sort, limit, and projection",
  "field-value filter, sort, limit, and projection",
  "Relation List element projection",
  "Formulas over a candidate set, with a custom field and a date",
  "group tags[].name",
];
const boundaryQueries = SCENARIO_QUERIES.filter((query) =>
  BOUNDARY_FILTERS.some(
    (filter) => query.name === `${filter} [both Libraries, key order]`,
  ),
);
const scenarioQueries = highest
  ? SCENARIO_QUERIES
  : SCENARIO_QUERIES.filter(
      (query) =>
        boundaryQueries.includes(query) || LOWEST_REQUESTS.includes(query.name),
    );

describe("parity of every plan with the forced scan", () => {
  {
    it.runIf(highest)("has a unique name for every scenario query", () => {
      const names = SCENARIO_QUERIES.map((query) => query.name);

      expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    });

    it.runIf(highest)(
      "calls every function, method and property of the language",
      () => {
        const texts = SCENARIO_QUERIES.map(({ request }) =>
          JSON.stringify(request),
        ).join("\n");
        const uncalled = (
          names: readonly string[],
          call: (name: string) => RegExp,
        ) => names.filter((name) => !call(name).test(texts));
        expect(
          {
            functions: uncalled(GLOBAL_FUNCTION_NAMES, (name) =>
              regex(`(?<![\\w.])${RegExp.escape(name)}\\(`),
            ),
            methods: uncalled(METHOD_NAMES, (name) =>
              regex(`\\.${RegExp.escape(name)}\\(`),
            ),
            properties: uncalled(PROPERTY_NAMES, (name) =>
              regex(`\\.${RegExp.escape(name)}(?![\\w(])`),
            ),
          },
          "Add a scenario query that calls each of these to SCENARIO_QUERIES.",
        ).toEqual({ functions: [], methods: [], properties: [] });
      },
    );

    it.runIf(highest)(
      "lowers each candidate leaf in a filter of the list",
      async () => {
        const { exit } = await runEffect(
          Effect.all(
            {
              vocabulary: readFieldVocabulary,
              collectionPaths: readCollectionPaths(SCENARIO_LIBRARIES.personal),
            },
            { concurrency: 1 },
          ),
          { client: scenario.db },
        );
        if (!Exit.isSuccess(exit)) throw new Error(String(exit.cause));
        const sources = { ...exit.value, library: SCENARIO_LIBRARIES.personal };
        const leaves = (plan: CandidatePlan | null): string[] =>
          plan === null
            ? []
            : plan.kind === "leaf"
              ? [plan.leaf.kind]
              : plan.plans.flatMap(leaves);
        const lowered = new Set(
          SCENARIO_QUERIES.flatMap(({ request: { filter } }) => {
            if (filter === undefined) return [];
            const planned = ITEMS.planFilter(filter);
            return "warnings" in planned
              ? leaves(planCandidates(planned.root, sources))
              : [];
          }),
        );
        expect(
          ["keys", ...Object.keys(LOWERINGS)].filter(
            (kind) => !lowered.has(kind),
          ),
          "Add a filter that lowers to each of these leaves to SCENARIO_QUERIES.",
        ).toEqual([]);
      },
    );

    it.runIf(highest)("pins the matches of each new filter", () => {
      expect(
        FILTERS.filter((filter) => !PINNED_FILTERS.includes(filter)).length,
        "Give each new filter its Indexed Keys in FILTER_MATCHES. When you pin or remove an older filter, lower FILTERS_WITHOUT_MATCHES to this count.",
      ).toBe(FILTERS_WITHOUT_MATCHES);
    });

    it.runIf(highest)("pins the matches of filters of the list only", () => {
      expect(
        SCENARIO_QUERIES.filter(
          (query) => query.matches && query.request.search === undefined,
        ),
      ).toHaveLength(PINNED_FILTERS.length);
    });
  }

  it.each(scenarioQueries.filter((query) => !query.matches))(
    "$name",
    async (query) => {
      await expectParity(query);
    },
  );

  it.each(
    scenarioQueries.flatMap(({ matches, ...query }) =>
      matches ? [{ ...query, matches }] : [],
    ),
  )("$name", async (query) => {
    const oracle = await expectParity(query);
    expect(indexedKeys(oracle), "the forced scan").toEqual(
      [...query.matches].sort(),
    );
  });
});

it.effect(
  "answers each page of the newest papers as the forced scan does, with ties, trash and papers with no date",
  () =>
    Effect.gen(function* () {
      using database = openScenarioDatabase(connectClient);
      database.sqlite.exec(`
    insert into items (itemID, itemTypeID, libraryID, key, dateAdded, dateModified)
      select itemID + copy.value ->> 0, itemTypeID, libraryID, (copy.value ->> 1) || substr(items.key, 2), dateAdded, dateModified
      from items, json_each('[[5000, "F"], [6300, "4"], [6400, "3"], [6500, "2"]]') as copy
      where items.key in ('ART2FULL', 'TIE2AAAA', 'GRP2BK22', 'BK2MNTH2');
    update items set dateAdded = 'none', dateModified = 'none'
      where libraryID = 1 and key in ('TIE2AAAA', 'FIE2AAAA', 'RPT2NDTE');
    update items set dateAdded = '2030-01-01 00:00:00', dateModified = '2030-01-01 00:00:00'
      where key like '_RT2FULL';`);
      const { personal, group } = SCENARIO_LIBRARIES;
      for (const field of ["dateAdded", "dateModified"])
        for (const libraries of [
          [personal, group],
          [group, personal],
          [personal],
        ])
          for (let limit = 1; limit <= 18; limit++) {
            const request: ItemQueryRequest = {
              libraries,
              fields: [field],
              sort: [{ field, direction: "desc" }],
              limit,
            };
            const page = yield* readersOfQuery(database.db, request);
            const scan = yield* readersOfQuery(database.db, request, {
              forceScan: true,
            });
            expect(page.readers).toContain("top-papers-by-date");
            expect(page.result, JSON.stringify(request)).toEqual(scan.result);
          }
    }),
);

function indexedKeys(outcome: unknown): string[] {
  const { result } = outcome as { result: { rows: { indexedKey: string }[] } };
  return result.rows.map((row) => row.indexedKey).sort();
}

{
  describe.runIf(highest)(
    "parity of every pause method with the forced scan",
    () => {
      it.each(
        SCENARIO_QUERIES.filter((query) =>
          [
            "no filter, identity-only, limit 2",
            "no filter, every relation, tie-heavy sort",
            "Tag filter, sort, limit, and projection",
            "no filter, both Libraries, every relation, tie-heavy sort",
            "group tags[].name",
          ].includes(query.name),
        ),
      )("$name", async (query) => {
        const oracle = await outcome(query, FORCED_SCAN);
        for (const method of PAUSE_METHODS) {
          expect(
            await outcome(query, PAUSE_METHOD_TUNING, {
              scheduler: method.scheduler(),
            }),
            `${query.name}: ${method.name} differs from the forced scan.`,
          ).toEqual(oracle);
        }
      });
    },
  );
}

const LEAF_INDEXES = ["itemTags_tagID", "itemData_fieldID", "itemData_valueID"];

{
  describe.runIf(highest)(
    "parity without the Tag and field-value indexes",
    () => {
      let unindexed: ScenarioDatabase<NodeDatabaseClient>;

      beforeAll(() => {
        unindexed = openScenarioDatabase(connectClient);
        for (const index of LEAF_INDEXES)
          unindexed.sqlite.exec(`drop index "${index}"`);
      });

      afterAll(() => {
        unindexed.close();
      });

      it.each(boundaryQueries)("$name", async (query) => {
        const oracle = await outcome(query, FORCED_SCAN);
        for (const plan of PLANS) {
          expect(
            await outcome(query, plan.tuning, { database: unindexed }),
            `${query.name}: ${plan.name} without the indexes differs from the forced scan with them.`,
          ).toEqual(oracle);
        }
      });
    },
  );
}

{
  describe.runIf(highest)("parity of generated filter combinations", () => {
    const GENERATED_FILTER_PARTS = [
      'title.contains("Exact")',
      'title.icontains("literature")',
      'publicationTitle.contains("Handbook")',
      'publicationTitle.icontains("handbook")',
      'title.contains("50%_off")',
      'title.icontains("50%_OFF")',
      'shortTitle.contains("气候")',
      'shortTitle.icontains("气候")',
      'volume.contains("12")',
      'volume.icontains("12")',
      'title.icontains("T")',
      'key == "ART2FULL"',
      'tags.containsAny("tie", "methods")',
      'tags.containsAll("to-read", "methods")',
      'tags.containsAny(["tie", "methods"])',
      'tags.containsAll(["to-read", "methods"])',
      'tags.containsAny("methods", "unknown-tag")',
      'tags.containsAll("methods", "unknown-tag")',
      "tags.containsAny(title)",
      'collections.containsAny("Thesis/Methods", "Teaching/Methods")',
      'collections.containsAll("Thesis", "Thesis/Methods")',
      'collections.containsAny(["Thesis/Methods", "Teaching/Methods"])',
      'collections.containsAll(["Thesis", "Thesis/Methods"])',
      'creators.named("lovelace", "hopper")',
      'hasTag("to-read", "attachment-method")',
    ];
    const TEXT_FILTER_PARTS = [
      'title.startsWith("Exact")',
      'title.icontains("exact")',
    ];
    const NESTED_FILTER_PARTS = [
      'key == "ART2FULL"',
      'tags.containsAny("tie", "methods")',
      'title.icontains("literature")',
    ];
    const queries: ScenarioQuery[] = [
      ...GENERATED_FILTER_PARTS.flatMap((part) => [
        `!(${part})`,
        ...TEXT_FILTER_PARTS.flatMap((text) => [
          `(${part}) && ${text}`,
          `(${part}) || ${text}`,
          ...(NESTED_FILTER_PARTS.includes(part)
            ? [
                `(${part}) == ${text}`,
                `if(${part}, ${text})`,
                `if(${part}, ${text}, tags.contains("methods"))`,
                `((${part}) || tags.contains("methods")) && ${text}`,
                `((${part}) && tags.contains("methods")) || ${text}`,
              ]
            : []),
        ]),
      ]),
      ...TEXT_FILTER_PARTS.map((text) => `!(${text})`),
    ].map((filter) => ({
      name: filter,
      libraries: ["personal", "group"],
      request: { filter, fields: [], sort: [] },
    }));

    it.each(queries)("$name", async (query) => {
      const oracle = await expectParity(query);
      expect(oracle).toHaveProperty("result");
    });
  });
}

it.each(["review.length", "custom.review.length"])(
  "preserves source-dependent property resolution for %s in every plan",
  async (access) => {
    using database = openScenarioDatabase(connectClient);
    database.sqlite.exec(
      "update fieldsCombined set fieldName = 'review.length' where fieldName = 'review.status'; update customFields set fieldName = 'review.length' where fieldName = 'review.status'",
    );
    const query: ScenarioQuery = {
      name: access,
      libraries: ["personal"],
      request: { filter: `${access} == 4`, fields: [], sort: [] },
    };
    const missing = await outcome(query, FORCED_SCAN, { database });
    expect(missing).toMatchObject({
      failure: {
        fault: {
          kind: "unknown",
          name: "review.length",
          dotted: true,
          at: { from: 0, to: access.length },
        },
      },
    });
    for (const { tuning } of PLANS)
      expect(await outcome(query, tuning, { database })).toEqual(missing);
    database.sqlite.exec(
      "update fieldsCombined set fieldName = 'review' where fieldName = 'mood'; update customFields set fieldName = 'review' where fieldName = 'mood'",
    );
    const property = await outcome(query, FORCED_SCAN, { database });
    expect(property).toMatchObject({
      result: {
        returnedCount: 1,
        rows: [{ indexedKey: "ART2FULL", values: {} }],
        warnings: [],
      },
    });
    for (const { tuning } of PLANS)
      expect(await outcome(query, tuning, { database })).toEqual(property);
    database.sqlite.exec(
      "update fieldsCombined set fieldName = 'review.status' where fieldName = 'review.length'; update customFields set fieldName = 'review.status' where fieldName = 'review.length'",
    );
    for (const { tuning } of PLANS)
      expect(await outcome(query, tuning, { database })).toEqual(property);
  },
);

{
  describe.runIf(highest)("Attachment parity with the forced scan", () => {
    const libraries = [SCENARIO_LIBRARIES.personal, SCENARIO_LIBRARIES.group];
    it.each(ATTACHMENT_SCENARIO_QUERIES)("request %# %j", async (request) => {
      const run = async (tuning: Tuning) => {
        const { exit } = await runEffect(
          collectQuery(ATTACHMENTS, { ...request, libraries }),
          {
            client: annotatedScenario().db,
            tuning,
            scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
          },
        );
        if (exit._tag === "Failure") throw new Error(String(exit.cause));
        return wire(exit.value);
      };
      const expected = await run(FORCED_SCAN);
      for (const plan of PLANS)
        expect(
          await run(plan.tuning),
          JSON.stringify({ request, libraries, plan }),
        ).toEqual(expected);
    });
  });
}

{
  it.each(PAGED_MARK_QUERIES)(
    "keeps scan parity for $name",
    async ({ dataset, request, lengths }) => {
      using source = openScenarioDatabase(connectClient, { annotations: true });
      seedPagedMarks(source.sqlite);
      const query = collectQuery(dataset, {
        ...request,
        libraries: [SCENARIO_LIBRARIES.personal],
      });
      const oracle = await runEffect(query, {
        client: source.db,
        tuning: FORCED_SCAN,
        scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
      });
      if (oracle.exit._tag === "Failure") throw Cause.squash(oracle.exit.cause);
      expect(
        Object.fromEntries(
          oracle.exit.value.rows!.map((row) => [
            row.values.key,
            row.values["annotations.length"],
          ]),
        ),
      ).toMatchObject(lengths);
      for (const { name, tuning } of PLANS) {
        const actual = await runEffect(query, {
          client: source.db,
          tuning,
          scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
        });
        if (actual.exit._tag === "Failure")
          throw Cause.squash(actual.exit.cause);
        expect(actual.exit.value, name).toEqual(oracle.exit.value);
      }
    },
  );

  it.runIf(highest).each(
    SHORT_FORM_PAIRS.map(([dataset, short, long]) => ({
      dataset,
      short,
      long,
    })),
  )(
    "gives the rows of the long form for $short on $dataset.id",
    async ({ dataset, short, long }) => {
      const source = annotatedScenario();
      const rows = async (filter: string, tuning: Tuning) => {
        const { exit } = await runEffect(
          collectQuery(dataset, {
            filter,
            fields: [],
            libraries: Object.values(SCENARIO_LIBRARIES),
          }),
          {
            client: source.db,
            tuning,
            scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
          },
        );
        if (exit._tag === "Failure") throw Cause.squash(exit.cause);
        return exit.value.rows!.map((row) => row.indexedKey);
      };
      const expected = await rows(long, FORCED_SCAN);
      expect(expected.length).toBeGreaterThan(0);
      for (const { tuning } of [{ tuning: FORCED_SCAN }, ...PLANS])
        expect(await rows(short, tuning)).toEqual(expected);
    },
  );

  it.runIf(highest).each(RELATION_SCENARIO_QUERIES)(
    "keeps scan parity for $name",
    async ({ dataset, request }) => {
      const source = annotatedScenario();
      for (const libraries of [Object.values(SCENARIO_LIBRARIES)]) {
        const query = collectQuery(dataset, { ...request, libraries }).pipe(
          Effect.provideService(ItemQuerySearch, searchModel(source.sqlite)),
          Effect.provideService(AttachmentFileResolver, (attachment) =>
            Effect.succeed({
              path: attachment.key === "PDF2LIVE" ? "/paper.pdf" : null,
              exists: attachment.key === "PDF2LIVE",
            }),
          ),
        );
        const oracle = await runEffect(query, {
          client: source.db,
          tuning: FORCED_SCAN,
          scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
        });
        if (oracle.exit._tag === "Failure")
          throw Cause.squash(oracle.exit.cause);
        for (const { name, tuning } of PLANS) {
          const actual = await runEffect(query, {
            client: source.db,
            tuning,
            scheduler: new ItemQueryScheduler({ budgetMs: Infinity }),
          });
          if (actual.exit._tag === "Failure")
            throw Cause.squash(actual.exit.cause);
          expect(actual.exit.value, name).toEqual(oracle.exit.value);
        }
      }
    },
  );
}
