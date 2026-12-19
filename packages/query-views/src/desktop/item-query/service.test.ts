import type { WorkerMeasurement } from "#worker/item-query/trace.ts";
import type {
  QueryJob,
  QueryTypedJob,
} from "#worker/item-query/worker-protocol.ts";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CliData } from "obsidian";

import {
  BULK_LIBRARY,
  bulkItemKey,
  openScenarioDatabase,
  seedBulkLibrary,
} from "@zotlit/db-testing/scenario";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { valueText } from "@zotlit/item-query";
import type { ProjectionJson } from "@zotlit/item-query";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import type { Ledger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import {
  anyOf,
  arrayContaining,
  objectContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
import { delimited } from "@zotlit/shared/delimited";
import {
  fileConfig,
  inProcessClient,
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { readsAnswering } from "@zotlit/zotero-reads/__fixtures__/reads.ts";
import {
  layerZoteroReads,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { ReadTooLarge } from "@zotlit/zotero-reads/contract/rpc.ts";
import {
  Connection,
  layerRcRef,
} from "@zotlit/zotero-reads/worker/connection.ts";
import type { ConnectionOpener } from "@zotlit/zotero-reads/worker/connection.ts";
import type { QueryJobRunner } from "@zotlit/zotero-reads/worker/handlers.ts";

import { nodeExportFiles } from "./export-files-node.ts";
import { queryJobRunner } from "./job.ts";

import {
  buildQueryService,
  layerTestQueryService,
} from "#__fixtures__/item-query.ts";
import { expectDescription } from "#__fixtures__/item-query/operational-diagnostic.ts";
import { QueryService } from "#obsidian/item-query/service.ts";
import { queryCancelledText } from "#worker/item-query/contract.ts";
import { serializeReply } from "#worker/item-query/render.ts";

const scenarioOf = (options?: Parameters<typeof openScenarioDatabase>[1]) =>
  Effect.acquireDisposable(
    Effect.sync(() => openScenarioDatabase(connectClient, options)),
  );

const SOURCE = (scenario: ScenarioDatabase<NodeDatabaseClient>) => ({
  sourceId: "captured-source",
  databasePath: scenario.path,
  dataDir: dirname(scenario.path),
  baseAttachmentPath: join(dirname(scenario.path), "linked"),
});

function counter() {
  const state = {
    leases: 0,
    jobs: [] as (QueryJob | QueryTypedJob)[],
    answerOptions: [] as unknown[],
  };
  const leased = Effect.runSync(SubscriptionRef.make(0));
  const entered = Effect.runSync(SubscriptionRef.make(0));
  const lease = (by: number) =>
    Effect.suspend(() => {
      state.leases += by;
      return SubscriptionRef.set(leased, state.leases);
    });
  const enter = (job: QueryJob | QueryTypedJob) => {
    state.jobs.push(job);
    Effect.runSync(SubscriptionRef.set(entered, state.jobs.length));
  };
  const wrap = (client: ZoteroReadsClient): ZoteroReadsClient => ({
    ...client,
    ItemQuery: (payload, options) => {
      enter(payload.job);
      return Effect.acquireUseRelease(
        lease(1),
        () => client.ItemQuery(payload, options),
        () => lease(-1),
      );
    },
    QueryAnswer: ((
      payload: Parameters<ZoteroReadsClient["QueryAnswer"]>[0],
      options?: { readonly streamBufferSize?: number },
    ) => {
      enter(payload.job);
      state.answerOptions.push(options);
      return Stream.unwrap(
        Effect.acquireRelease(lease(1), () => lease(-1)).pipe(
          Effect.as(client.QueryAnswer(payload, options)),
        ),
      );
    }) as ZoteroReadsClient["QueryAnswer"],
  });
  return { state, leased, entered, wrap };
}

const reach = (count: SubscriptionRef.SubscriptionRef<number>, n: number) =>
  SubscriptionRef.changes(count).pipe(
    Stream.filter((value) => value >= n),
    Stream.take(1),
    Stream.runDrain,
  );

const harness = Effect.fnUntraced(function* (
  scenario: ScenarioDatabase<NodeDatabaseClient>,
  {
    opener = sharedClientOpener(scenario.db),
    queryJobs = queryJobRunner,
    commit = Effect.void,
  }: {
    readonly opener?: ConnectionOpener;
    readonly queryJobs?: QueryJobRunner;
    readonly commit?: Effect.Effect<void>;
  } = {},
) {
  const { state, leased, entered, wrap } = counter();
  const opened = Deferred.makeUnsafe<void>();
  let borrows = 0;
  let borrowed = 0;
  let idle: Deferred.Deferred<void> | undefined;
  const connection = Layer.effect(
    Connection,
    Effect.map(Connection, (opened) =>
      Connection.of({
        ...opened,
        borrow: Effect.acquireRelease(
          Effect.sync(() => {
            borrows++;
            borrowed++;
          }),
          () =>
            Effect.sync(() => {
              borrows--;
              if (borrows > 0 || idle === undefined) return;
              Deferred.doneUnsafe(idle, Exit.void);
              idle = undefined;
            }),
        ).pipe(Effect.andThen(opened.borrow)),
      }),
    ),
  ).pipe(Layer.provide(layerRcRef(opener)));
  const client = Effect.map(
    inProcessClient(
      connection,
      { queryJobs },
      fileConfig(scenario.path, SOURCE(scenario).sourceId),
    ),
    (client) => wrap(client),
  );
  const contextResult = yield* Layer.build(layerZoteroReads(client));
  const { reads } = Context.get(contextResult, ZoteroReads);
  const scope = yield* Scope.Scope;
  const serviceScope = yield* Scope.fork(scope);
  const context = yield* Layer.buildWithScope(
    layerTestQueryService({
      reads,
      pluginVersion: "2.2.0-beta.2",
      source: SOURCE(scenario),
      effective: () => MY_LIBRARY_SCOPE,
      vaultName: "Query tests",
      basePath: dirname(scenario.path),
      exportFiles: (fs) =>
        nodeExportFiles({
          ...fs,
          open: (path, options) =>
            Effect.tap(fs.open(path, options), () =>
              Deferred.done(opened, Exit.void),
            ),
          link: (from, to) => Effect.andThen(commit, fs.link(from, to)),
        }),
    }),
    serviceScope,
  );
  return {
    service: Context.get(context, QueryService),
    leases: () => state.leases,
    leased: (n: number) => reach(leased, n),
    entered: (n: number) => reach(entered, n),
    exportOpened: Deferred.await(opened),
    jobs: () => state.jobs,
    answerOptions: () => state.answerOptions,
    borrowsReleased: Effect.suspend(() =>
      borrows === 0
        ? Effect.void
        : Deferred.await((idle ??= Deferred.makeUnsafe<void>())),
    ),
    borrowed: () => borrowed,
    unload: Scope.close(serviceScope, Exit.void),
  };
});

type Row = {
  indexedKey: string;
  values: Record<string, ProjectionJson>;
};

interface Answer {
  readonly ok: boolean;
  readonly request: object;
  readonly schema: object;
  readonly rows: Row[];
  readonly groups: { value: string | null; rows: Row[] }[];
  readonly defaults: Record<string, { fields: string[] }>;
  readonly datasets: Record<string, { fields: string[] }>;
  readonly customFields: { name: string }[];
  readonly diagnostic: { hint: string; message: string; report: string[] };
}

const parseAnswer = (text: string): Answer => {
  const parsed: unknown = JSON.parse(text);
  return parsed as Answer;
};

const json = <E>(answer: Effect.Effect<string, E>) =>
  Effect.map(answer, (text) => parseAnswer(text));

const started = <A, E>(call: Effect.Effect<A, E>) =>
  Effect.forkChild(call, { startImmediately: true });

const interruptedOnly = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause);

const files = (directory: string) => Effect.promise(() => readdir(directory));
const temporary = (names: readonly string[]) =>
  names.filter((name) => name.endsWith(".zotlit-partial"));
const readText = (path: string) => Effect.promise(() => readFile(path, "utf8"));
const gate = () => {
  const reached = Deferred.makeUnsafe<void>();
  const opened = Deferred.makeUnsafe<void>();
  return {
    pass: Effect.andThen(
      Deferred.done(reached, Exit.void),
      Deferred.await(opened),
    ),
    reached: Deferred.await(reached),
    open: Deferred.done(opened, Exit.void),
  };
};

const answerHeldAt = (
  at: "head" | "end",
  held: Effect.Effect<void>,
): QueryJobRunner => ({
  ...queryJobRunner,
  answer: (job, read) => {
    const hold = Stream.fromEffectDrain(held);
    const answer = queryJobRunner.answer(job, read);
    return at === "head"
      ? Stream.concat(hold, answer)
      : Stream.concat(answer, hold);
  },
});

const bulk = {
  library: `group:${BULK_LIBRARY.groupID}`,
  limit: "all",
  fields: '["title","tags"]',
};

const DATASETS = [
  {
    dataset: "items",
    command: "zotlit:query",
    schemaCommand: "zotlit:query-schema",
    asset: "query",
    params: { limit: "all", fields: '["title","date","creators"]' },
    returnedCount: 10,
    defaults: {
      fields: ["itemType", "title", "creators", "date", "dateModified"],
      sort: [{ field: "dateModified", direction: "desc" }],
      limit: 100,
      library: { source: "library-scope" },
    },
    customField: { path: 'custom["review.status"]' },
  },
  {
    dataset: "annotations",
    command: "zotlit:query",
    schemaCommand: "zotlit:query-schema",
    asset: "query",
    params: { filter: 'item.indexedKey == "ART2FULL"', limit: "all" },
    returnedCount: 12,
    defaults: {
      fields: [
        "type",
        "text",
        "comment",
        "color",
        "colorName",
        "pageLabel",
        "pageIndex",
        "tags",
        "dateAdded",
        "dateModified",
        "hasExcerptImage",
        "attachment",
        "item.title",
        "item.citationKey",
      ],
      sort: [
        { field: "item.dateModified", direction: "desc" },
        { field: "attachment.indexedKey", direction: "asc" },
        { field: "sortIndex", direction: "asc" },
      ],
      limit: 100,
      library: { source: "library-scope" },
    },
    customField: { path: 'custom["review.status"]' },
  },
] as const;

describe.each(DATASETS)("$dataset CLI dataset through the service", (cli) => {
  const { dataset, command, schemaCommand } = cli;
  const annotated = () =>
    scenarioOf({ storage: "temp-directory", annotations: true });

  it.effect(
    "answers the pretty versioned envelope of the source and keeps the id out of the request",
    () =>
      Effect.gen(function* () {
        const scenario = yield* annotated();
        const { service, leases, jobs } = yield* harness(scenario);

        const text = yield* service.query(
          cliInput({
            from: dataset,
            ...cli.params,
            id: "envelope",
          }),
        );

        const answer = parseAnswer(text);
        expect(text).toBe(JSON.stringify(answer, null, 2));
        expect(Object.keys(answer)).toEqual([
          "contractVersion",
          "command",
          "ok",
          "identity",
          "libraries",
          "request",
          "returnedCount",
          "truncated",
          "warnings",
          "rows",
        ]);
        expect(answer).toMatchObject({
          contractVersion: 4,
          command,
          ok: true,
          identity: {
            vault: { name: "Query tests" },
            source: {
              kind: "file",
              id: "captured-source",
              databasePath: scenario.path,
            },
          },
          returnedCount: cli.returnedCount,
        });
        expect(answer.request).not.toHaveProperty("id");
        expect(jobs()).toEqual([
          expect.objectContaining({ schema: false, dataset, command }),
        ]);
        expect(jobs()[0]?.attachmentPaths).toEqual({
          dataDir: dirname(scenario.path),
          baseAttachmentPath: join(dirname(scenario.path), "linked"),
        });
        expect(leases()).toBe(0);
      }),
  );

  it.effect(
    "answers query-id-in-use for an id that a query of either dataset holds",
    () =>
      Effect.gen(function* () {
        const annotatedResult = yield* annotated();
        const { service } = yield* harness(annotatedResult);
        const other = DATASETS.find((entry) => entry.dataset !== dataset)!;
        const first = yield* started(
          service.query(cliInput({ from: dataset, ...cli.params, id: "job" })),
        );

        for (const { dataset: second, command: answered } of [cli, other]) {
          const jsonResult = yield* json(
            service.query(cliInput({ from: second, id: "job" })),
          );
          expect(jsonResult).toEqual({
            contractVersion: 4,
            command: answered,
            ok: false,
            diagnostic: objectContaining({
              code: "query-id-in-use",
              details: { parameter: "id" },
            }),
          });
        }
        const firstResult = yield* Fiber.join(first);
        expect(JSON.parse(firstResult)).toMatchObject({
          command,
          ok: true,
        });
        const cancelResult = yield* service.cancel("job");
        expect(cancelResult).toBe(false);
      }),
  );

  it.effect(
    "exports the inline envelope to a new file, answers its receipt, and keeps an existing file",
    () =>
      Effect.gen(function* () {
        const scenario = yield* annotated();
        const { service, leases } = yield* harness(scenario);
        const inline = yield* service.query(
          cliInput({ from: dataset, ...cli.params }),
        );
        const output = join(dirname(scenario.path), `${dataset}.json`);

        const receipt = yield* json(
          service.query(cliInput({ from: dataset, ...cli.params, output })),
        );

        expect(receipt).toMatchObject({
          command,
          ok: true,
          returnedCount: cli.returnedCount,
          file: {
            path: output,
            bytes: Buffer.byteLength(inline),
            format: "json",
          },
        });
        expect(receipt).not.toHaveProperty("rows");
        const text = yield* readText(output);
        expect(text).toBe(inline);
        yield* Effect.promise(() => writeFile(output, "keep this content"));
        const jsonResult = yield* json(
          service.query(cliInput({ from: dataset, ...cli.params, output })),
        );
        expect(jsonResult).toMatchObject({
          command,
          ok: false,
          diagnostic: { code: "output-error" },
        });
        const keptText = yield* readText(output);
        expect(keptText).toBe("keep this content");
        expect(leases()).toBe(0);
        const filesResult = yield* files(dirname(output));
        expect(temporary(filesResult)).toEqual([]);
      }),
  );

  it.effect("cancels a named export by its id and frees the id", () =>
    Effect.gen(function* () {
      const scenario = yield* annotated();
      const { service, leases } = yield* harness(scenario);
      const output = join(dirname(scenario.path), `cancelled-${dataset}.json`);
      const running = yield* started(
        service.query(
          cliInput({ from: dataset, ...cli.params, id: "shared", output }),
        ),
      );

      const cancelResult = yield* service.cancel("shared");
      expect(cancelResult).toBe(true);
      const error = yield* Effect.flip(Fiber.join(running));
      expect(error).toMatchObject({
        _tag: "QueryCancelled",
        message: queryCancelledText("shared"),
      });

      const secondCancel = yield* service.cancel("shared");
      expect(secondCancel).toBe(false);
      const runningJobs = yield* service.runningJobs;
      expect(runningJobs).toBe(0);
      expect(leases()).toBe(0);
      const names = yield* files(dirname(output));
      expect(names).not.toContain(`cancelled-${dataset}.json`);
      expect(temporary(names)).toEqual([]);
      const jsonResult = yield* json(
        service.query(cliInput({ from: dataset, ...cli.params, id: "shared" })),
      );
      expect(jsonResult).toMatchObject({ command, ok: true });
    }),
  );

  it.effect(
    "answers the schema download, source custom fields and CLI defaults",
    () =>
      Effect.gen(function* () {
        const annotatedResult = yield* annotated();
        const { service, leases, jobs } = yield* harness(annotatedResult);

        const text = yield* service.schema(cliInput({ from: dataset }));

        const answer = parseAnswer(text);
        expect(text).toBe(JSON.stringify(answer, null, 2));
        expect(Object.keys(answer)).toEqual([
          "contractVersion",
          "command",
          "ok",
          "identity",
          "schema",
          "customFields",
          "datasets",
          "defaults",
        ]);
        expect(answer).toMatchObject({
          contractVersion: 4,
          command: schemaCommand,
          ok: true,
          identity: { source: { id: "captured-source" } },
          schema: {
            url: `https://github.com/aidenlx/zotlit/releases/download/res-2.2.0-beta.2/${cli.asset}.schema.json`,
            fileName: `zotlit-${cli.asset}-2.2.0-beta.2.schema.json`,
          },
          customFields: arrayContaining([
            expect.objectContaining(cli.customField),
          ]),
        });
        expect(Object.keys(answer.schema)).toEqual(["url", "fileName"]);
        expect(answer.defaults).toEqual({ [dataset]: cli.defaults });
        expect(jobs()).toEqual([
          expect.objectContaining({
            schema: true,
            dataset,
            command: schemaCommand,
          }),
        ]);
        const jsonResult = yield* json(
          service.schema(cliInput({ from: dataset, library: "personal" })),
        );
        expect(jsonResult).toMatchObject({
          contractVersion: 4,
          command: schemaCommand,
          ok: false,
          diagnostic: {
            code: "invalid-argument",
            details: { parameter: "library" },
          },
        });
        expect(jobs()).toHaveLength(1);
        expect(leases()).toBe(0);
      }),
  );

  it.effect(
    "answers a failure with its command: an unknown field, and an unavailable source",
    () =>
      Effect.gen(function* () {
        const scenario = yield* annotated();
        const available = yield* harness(scenario);
        const jsonResult = yield* json(
          available.service.query(
            cliInput({
              from: dataset,
              ...cli.params,
              fields: '["notAField"]',
            }),
          ),
        );
        expect(jsonResult).toMatchObject({
          contractVersion: 4,
          command,
          ok: false,
          diagnostic: { code: "unknown-field" },
        });
        const unavailable = yield* harness(scenario, {
          opener: () => {
            throw new Error("The source is closed. Try again.");
          },
        });
        for (const [answered, answer] of [
          [
            command,
            yield* unavailable.service.query(cliInput({ from: dataset })),
          ],
          [
            schemaCommand,
            yield* unavailable.service.schema(cliInput({ from: dataset })),
          ],
        ] as const) {
          const result = parseAnswer(answer);
          expect(result).toMatchObject({
            command: answered,
            ok: false,
            diagnostic: { code: "source-unavailable" },
          });
          expectDescription(result.diagnostic);
        }
        expect(unavailable.leases()).toBe(0);
      }),
  );
});

describe("Item Query worker jobs", () => {
  it.effect(
    "reports invalid paths, and leaves no file on a query failure",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        const { service, leases } = yield* harness(scenario);
        const jsonResult = yield* json(
          service.query(cliInput({ from: "items", output: "relative.json" })),
        );
        expect(jsonResult).toMatchObject({
          diagnostic: { code: "invalid-argument" },
        });
        const output = join(dirname(scenario.path), "missing", "items.json");
        const missingFolderAnswer = yield* json(
          service.query(cliInput({ from: "items", output })),
        );
        expect(missingFolderAnswer).toMatchObject({
          diagnostic: { code: "output-error" },
        });
        const unknownFieldAnswer = yield* json(
          service.query(
            cliInput({ from: "items", output, fields: '["notAField"]' }),
          ),
        );
        expect(unknownFieldAnswer).toMatchObject({
          diagnostic: { code: "unknown-field" },
        });
        expect(leases()).toBe(0);
      }),
  );

  it.effect.skipIf(process.platform === "win32")(
    "reports a write failure in a folder that denies writes",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        const { service, leases } = yield* harness(scenario);
        const denied = join(dirname(scenario.path), "denied");
        yield* Effect.promise(() => mkdir(denied, { mode: 0o000 }));
        const answer = yield* json(
          service.query(
            cliInput({ from: "items", output: join(denied, "items.json") }),
          ),
        ).pipe(Effect.ensuring(Effect.promise(() => chmod(denied, 0o700))));
        expect(answer).toMatchObject({ diagnostic: { code: "output-error" } });
        expect(leases()).toBe(0);
      }),
  );

  it.effect(
    "exports the rows of the JSON answer as CSV and TSV files, a group column first when the query groups",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({
          storage: "temp-directory",
          annotations: true,
        });
        const { service, leases } = yield* harness(scenario);
        const params = {
          from: "items",
          limit: "all",
          fields: '["title","date","creators","tags"]',
        };
        const fields = ["title", "date", "creators", "tags"];
        const lines = (rows: readonly Row[], group: string[] = []) =>
          rows.map((row) => [
            ...group,
            row.indexedKey,
            ...fields.map((field) => valueText(row.values[field])),
          ]);
        const answer = yield* json(service.query(cliInput(params)));
        expect(answer.rows.length).toBeGreaterThan(0);

        for (const format of ["csv", "tsv"] as const) {
          const output = join(dirname(scenario.path), `items.${format}`);
          const receipt = yield* json(
            service.query(cliInput({ ...params, format, output })),
          );
          const text = yield* readText(output);
          expect(receipt).toMatchObject({
            ok: true,
            returnedCount: answer.rows.length,
            file: { path: output, bytes: Buffer.byteLength(text), format },
          });
          expect(receipt).not.toHaveProperty("rows");
          expect(text).toBe(
            delimited(
              [["indexedKey", ...fields], ...lines(answer.rows)],
              format,
            ),
          );
        }
        const csv = yield* Effect.promise(() =>
          readFile(join(dirname(scenario.path), "items.csv")),
        );
        expect([...csv.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
        const textResult = yield* readText(
          join(dirname(scenario.path), "items.tsv"),
        );
        expect(textResult).toMatch(
          /^indexedKey\ttitle\tdate\tcreators\ttags\n/,
        );

        const grouped = { ...params, group: "itemType" };
        const { groups } = yield* json(service.query(cliInput(grouped)));
        expect(groups.length).toBeGreaterThan(1);
        const output = join(dirname(scenario.path), "grouped.csv");
        yield* service.query(cliInput({ ...grouped, format: "csv", output }));
        const groupedCsv = yield* readText(output);
        expect(groupedCsv).toBe(
          delimited(
            [
              ["group", "indexedKey", ...fields],
              ...groups.flatMap((group) =>
                lines(group.rows, [valueText(group.value)]),
              ),
            ],
            "csv",
          ),
        );
        expect(leases()).toBe(0);
      }),
  );

  it.effect.each<{
    name: string;
    params: CliData;
    totalCount: number;
    returnedCount: number;
    groups: number;
  }>([
    {
      name: "library groups",
      params: { group: "library", library: "all", limit: "1", fields: "[]" },
      totalCount: 12,
      returnedCount: 2,
      groups: 2,
    },
    {
      name: "overlapping element groups",
      params: {
        group: "tags[].name",
        filter: 'tags.contains("methods")',
        library: "personal",
        limit: "all",
        fields: "[]",
        sort: "key",
      },
      totalCount: 2,
      returnedCount: 4,
      groups: 3,
    },
  ])(
    "exports a grouped JSON answer byte-identical to the inline answer, with a receipt that holds no groups: $name",
    ({ params, totalCount, returnedCount, groups }) =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        const { service, leases } = yield* harness(scenario);
        const inline = yield* service.query(
          cliInput({ from: "items", ...params }),
        );
        const output = join(dirname(scenario.path), "grouped.json");

        const receipt = yield* json(
          service.query(cliInput({ from: "items", ...params, output })),
        );

        const saved = yield* readText(output);
        expect(saved).toBe(inline);
        expect(
          (JSON.parse(saved) as { groups: unknown[] }).groups,
        ).toHaveLength(groups);
        expect(receipt).toMatchObject({
          ok: true,
          totalCount,
          returnedCount,
          file: {
            path: output,
            bytes: Buffer.byteLength(saved),
            format: "json",
          },
        });
        expect(receipt).not.toHaveProperty("groups");
        expect(receipt).not.toHaveProperty("rows");
        expect(leases()).toBe(0);
      }),
  );

  it.effect(
    "asks for an output file with CSV and TSV, and names the formats it writes",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        const { service, leases } = yield* harness(scenario);
        const jsonResult = yield* json(
          service.query(cliInput({ from: "items", format: "csv" })),
        );
        expect(jsonResult).toMatchObject({
          ok: false,
          diagnostic: {
            code: "invalid-argument",
            message: stringContaining("requires an output file"),
            details: { parameter: "format" },
          },
        });
        const output = join(dirname(scenario.path), "items.xlsx");
        const xlsxAnswer = yield* json(
          service.query(cliInput({ from: "items", format: "xlsx", output })),
        );
        expect(xlsxAnswer).toMatchObject({
          ok: false,
          diagnostic: {
            code: "invalid-argument",
            message: "format 'xlsx' is not an output format.",
            details: { parameter: "format" },
          },
        });
        const filesResult = yield* files(dirname(output));
        expect(filesResult).not.toContain("items.xlsx");
        const jsonAnswer = yield* json(
          service.query(cliInput({ from: "items", format: "json" })),
        );
        expect(jsonAnswer).toMatchObject({ ok: true });
        expect(leases()).toBe(0);
      }),
  );

  it.effect(
    "bounds inline replies and exports every row of a large result",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 6000);
        const { service } = yield* harness(scenario);
        const jsonResult = yield* json(
          service.query(cliInput({ from: "items", ...bulk })),
        );
        expect(jsonResult).toMatchObject({
          diagnostic: { code: "result-too-large" },
        });
        const output = join(dirname(scenario.path), "large.json");
        const receipt = yield* json(
          service.query(cliInput({ from: "items", ...bulk, output })),
        );
        const text = yield* readText(output);
        expect(receipt).toMatchObject({
          ok: true,
          returnedCount: 6000,
          warnings: [],
          file: { bytes: Buffer.byteLength(text) },
        });
        expect(parseAnswer(text).rows).toHaveLength(6000);
        const csvOutput = join(dirname(scenario.path), "large.csv");
        const csvReceipt = yield* json(
          service.query(
            cliInput({
              from: "items",
              ...bulk,
              format: "csv",
              output: csvOutput,
            }),
          ),
        );
        expect(csvReceipt).toMatchObject({
          ok: true,
          returnedCount: 6000,
          file: { format: "csv" },
        });
        const csvLines = (yield* readText(csvOutput)).split("\r\n");
        expect(csvLines).toHaveLength(6002);
        expect(csvLines.at(-1)).toBe("");
        expect(JSON.parse(text)).toMatchObject({
          ok: true,
          returnedCount: 6000,
          truncated: false,
          warnings: [],
        });
      }),
  );

  it.effect(
    "stops an inline query above the limit early, and ends its borrow",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 20000);
        let sent = 0;
        const counted: QueryJobRunner = {
          ...queryJobRunner,
          answer: (job, read) =>
            queryJobRunner.answer(job, read).pipe(
              Stream.tap((part) =>
                Effect.sync(() => {
                  if (part._tag === "Chunk") sent += part.bytes.byteLength;
                }),
              ),
            ),
        };
        const { service, leases, answerOptions, borrowsReleased, borrowed } =
          yield* harness(scenario, { queryJobs: counted });
        const jsonResult = yield* json(
          service.query(cliInput({ from: "items", ...bulk })),
        );
        expect(jsonResult).toMatchObject({
          ok: false,
          diagnostic: {
            code: "result-too-large",
            hint: "No correction. The answer exceeds the inline size limit.",
          },
        });
        expect(leases()).toBe(0);
        expect(borrowed()).toBeGreaterThan(0);
        yield* borrowsReleased;
        expect(answerOptions()).toEqual([
          expect.objectContaining({ streamBufferSize: 0 }),
        ]);
        const stopped = sent;
        const output = join(dirname(scenario.path), "complete.json");
        yield* service.query(cliInput({ from: "items", ...bulk, output }));
        const text = yield* readText(output);
        const complete = Buffer.byteLength(text);
        expect(stopped).toBeGreaterThan(1024 * 1024);
        expect(stopped).toBeLessThanOrEqual(1024 * 1024 + 2 * 256 * 1024);
        expect(complete).toBeGreaterThan(2 * stopped);
      }),
  );

  it.effect(
    "bounds a listing of zotlit:query-values and gives a recovery action for this command",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        scenario.sqlite
          .prepare(
            "insert into collections (collectionName, libraryID, key) values (?, 1, 'HUGECL22')",
          )
          .run("a".repeat(1024 * 1024));
        const { service, leases } = yield* harness(scenario);
        const result = yield* json(
          service.values(cliInput({ kind: "collections", limit: "all" })),
        );
        expect(result).toMatchObject({
          ok: false,
          diagnostic: { code: "result-too-large" },
        });
        expect(result.diagnostic.hint).toBe(
          "No correction. The answer exceeds the inline size limit.",
        );
        expect(result.diagnostic.report.at(-1)).toBe(result.diagnostic.hint);
        expect(leases()).toBe(0);
      }),
  );

  it.effect(
    "gives the measure command the Worker measurement of a query that fails and of a result above the inline limit",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 6000);
        const { service } = yield* harness(scenario);
        const measured = (params: CliData) =>
          Effect.gen(function* () {
            const measurements: WorkerMeasurement[] = [];
            const answer = yield* json(
              service.measure(cliInput(params), {
                heap: false,
                completed: (measurement) => measurements.push(measurement),
              }),
            );
            return { answer, measurements };
          });

        const failed = yield* measured({ fields: '["notAField"]' });
        const tooLarge = yield* measured({ from: "items", ...bulk });

        expect(failed.answer).toMatchObject({
          ok: false,
          diagnostic: { code: "unknown-field" },
        });
        expect(failed.measurements).toEqual([
          expect.objectContaining({ workerMs: anyOf(Number) }),
        ]);
        expect(tooLarge.answer).toMatchObject({
          ok: false,
          diagnostic: { code: "result-too-large" },
        });
        expect(tooLarge.measurements).toEqual([
          expect.objectContaining({ workerMs: anyOf(Number) }),
        ]);
      }),
  );

  it.effect(
    "cancels a queued export at once, and starts no borrow for it",
    () => {
      const release = Deferred.makeUnsafe<void>();
      return Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 1);
        const holding = yield* Queue.unbounded<void>();
        const held: QueryJobRunner = {
          ...queryJobRunner,
          answer: (job, read) =>
            Stream.unwrap(
              Effect.as(
                Queue.offer(holding, undefined),
                queryJobRunner
                  .answer(job, read)
                  .pipe(Stream.tap(() => Deferred.await(release))),
              ),
            ),
        };
        const { service, leases, leased, borrowed } = yield* harness(scenario, {
          queryJobs: held,
        });
        const directory = dirname(scenario.path);
        const exportTo = (id: string) =>
          started(
            service.query(
              cliInput({
                from: "items",
                ...bulk,
                id,
                output: join(directory, `${id}.json`),
              }),
            ),
          );
        const first = yield* exportTo("first");
        const second = yield* exportTo("second");
        yield* Queue.take(holding);
        yield* Queue.take(holding);
        const borrowsWithSlotsHeld = borrowed();
        const queued = yield* exportTo("queued");
        yield* leased(3);
        expect(leases()).toBe(3);

        const cancelResult = yield* service.cancel("queued");
        expect(cancelResult).toBe(true);

        const error = yield* Effect.flip(Fiber.join(queued));
        expect(error).toMatchObject({
          _tag: "QueryCancelled",
          message: queryCancelledText("queued"),
        });
        expect(borrowed()).toBe(borrowsWithSlotsHeld);
        expect(first.pollUnsafe()).toBeUndefined();
        expect(second.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(release, undefined);
        const firstResult = yield* Fiber.join(first);
        expect(JSON.parse(firstResult)).toMatchObject({
          ok: true,
        });
        const secondResult = yield* Fiber.join(second);
        expect(JSON.parse(secondResult)).toMatchObject({
          ok: true,
        });
        expect(borrowed()).toBe(borrowsWithSlotsHeld);
        const filesResult = yield* files(directory);
        expect(temporary(filesResult)).toEqual([]);
      }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
    },
  );

  it.effect(
    "cancels an export and a queued job, lets another query finish, and recovers a worker",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 20000);
        const { service, leases, entered, exportOpened } =
          yield* harness(scenario);
        const output = join(dirname(scenario.path), "cancelled.json");
        const running = yield* started(
          service.query(cliInput({ from: "items", ...bulk, output })),
        );
        const other = yield* started(
          service.query(
            cliInput({ from: "items", ...bulk, fields: "[]", limit: "100" }),
          ),
        );
        const waiting = yield* started(
          service.query(cliInput({ from: "items", limit: "1" })),
        );
        yield* entered(3);
        yield* Fiber.interrupt(waiting);
        const waitingResult = yield* Fiber.await(waiting);
        expect(interruptedOnly(waitingResult)).toBe(true);
        yield* exportOpened;
        const filesResult = yield* files(dirname(output));
        expect(temporary(filesResult).length).toBeGreaterThan(0);

        yield* Fiber.interrupt(running);

        const runningResult = yield* Fiber.await(running);
        expect(interruptedOnly(runningResult)).toBe(true);
        const otherResult = yield* Fiber.join(other);
        expect(JSON.parse(otherResult)).toMatchObject({
          ok: true,
        });
        expect(leases()).toBe(0);
        const names = yield* files(dirname(output));
        expect(names).not.toContain("cancelled.json");
        expect(temporary(names)).toEqual([]);
        const jsonResult = yield* json(
          service.query(cliInput({ from: "items", limit: "1" })),
        );
        expect(jsonResult).toMatchObject({ ok: true, returnedCount: 1 });
      }),
  );

  it.effect(
    "cancels a named export while it writes rows, and leaves other queries running",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 20000);
        const { service, leases, exportOpened } = yield* harness(scenario);
        const output = join(dirname(scenario.path), "named.json");
        const running = yield* started(
          service.query(
            cliInput({ from: "items", ...bulk, id: "export", output }),
          ),
        );
        const other = yield* started(
          service.query(
            cliInput({ from: "items", ...bulk, id: "other", limit: "100" }),
          ),
        );
        const unnamed = yield* started(
          service.query(cliInput({ from: "items", ...bulk, limit: "100" })),
        );
        yield* exportOpened;
        const filesResult = yield* files(dirname(output));
        expect(temporary(filesResult).length).toBeGreaterThan(0);

        const cancelResult = yield* service.cancel("export");
        expect(cancelResult).toBe(true);
        const error = yield* Effect.flip(Fiber.join(running));
        expect(error).toMatchObject({
          _tag: "QueryCancelled",
          message: queryCancelledText("export"),
        });

        const otherResult = yield* Fiber.join(other);
        expect(JSON.parse(otherResult)).toMatchObject({
          ok: true,
        });
        const unnamedResult = yield* Fiber.join(unnamed);
        expect(JSON.parse(unnamedResult)).toMatchObject({
          ok: true,
        });
        expect(leases()).toBe(0);
        const names = yield* files(dirname(output));
        expect(names).not.toContain("named.json");
        expect(temporary(names)).toEqual([]);
        const exportCancel = yield* service.cancel("export");
        expect(exportCancel).toBe(false);
        const otherCancel = yield* service.cancel("other");
        expect(otherCancel).toBe(false);
        const runningJobs = yield* service.runningJobs;
        expect(runningJobs).toBe(0);
        const jsonResult = yield* json(
          service.query(cliInput({ from: "items", id: "export", limit: "1" })),
        );
        expect(jsonResult).toMatchObject({ ok: true, returnedCount: 1 });
      }),
  );

  it.effect("cancels a running inline query by its id and frees the id", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ storage: "temp-directory" });
      seedBulkLibrary(scenario.sqlite, 20000);
      const { service, leases, leased, jobs } = yield* harness(scenario);
      const running = yield* started(
        service.query(
          cliInput({ from: "items", ...bulk, fields: "[]", id: "inline" }),
        ),
      );
      yield* leased(1);
      expect(leases()).toBe(1);

      const cancelResult = yield* service.cancel("inline");
      expect(cancelResult).toBe(true);
      const error = yield* Effect.flip(Fiber.join(running));
      expect(error).toMatchObject({
        _tag: "QueryCancelled",
        message: queryCancelledText("inline"),
      });

      expect(jobs()).toHaveLength(1);
      expect(leases()).toBe(0);
      const secondCancel = yield* service.cancel("inline");
      expect(secondCancel).toBe(false);
      const runningJobs = yield* service.runningJobs;
      expect(runningJobs).toBe(0);
      const jsonResult = yield* json(
        service.query(cliInput({ from: "items", id: "inline", limit: "1" })),
      );
      expect(jsonResult).toMatchObject({ ok: true, returnedCount: 1 });
    }),
  );

  it.effect(
    "frees the ID of a query that fails, and of a request that is invalid",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        const { service, leases } = yield* harness(scenario);
        const jsonResult = yield* json(
          service.query(
            cliInput({
              from: "items",
              id: "job",
              fields: '["notAField"]',
            }),
          ),
        );
        expect(jsonResult).toMatchObject({
          diagnostic: { code: "unknown-field" },
        });
        const zeroLimitAnswer = yield* json(
          service.query(cliInput({ from: "items", id: "job", limit: "0" })),
        );
        expect(zeroLimitAnswer).toMatchObject({
          diagnostic: { code: "invalid-argument" },
        });
        const missing = join(dirname(scenario.path), "missing", "items.json");
        const missingAnswer = yield* json(
          service.query(
            cliInput({ from: "items", id: "job", output: missing }),
          ),
        );
        expect(missingAnswer).toMatchObject({
          diagnostic: { code: "output-error" },
        });
        const cancelResult = yield* service.cancel("job");
        expect(cancelResult).toBe(false);
        const runningJobs = yield* service.runningJobs;
        expect(runningJobs).toBe(0);
        const reusedAnswer = yield* json(
          service.query(cliInput({ from: "items", id: "job", limit: "1" })),
        );
        expect(reusedAnswer).toMatchObject({ ok: true });
        expect(leases()).toBe(0);
      }),
  );

  it.effect.each([
    { phase: "the wait for the Head", hold: "head", outcome: "cancelled" },
    { phase: "the read of the chunks", hold: "end", outcome: "cancelled" },
    { phase: "the commit of the file", hold: "commit", outcome: "answered" },
  ] as const)(
    "settles a cancel in $phase as $outcome, with one outcome and a free ID",
    ({ hold, outcome }) =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        const held = gate();
        const { service, leases, exportOpened } = yield* harness(
          scenario,
          hold === "commit"
            ? { commit: held.pass }
            : { queryJobs: answerHeldAt(hold, held.pass) },
        );
        const output = join(dirname(scenario.path), "race.json");
        const running = yield* started(
          service.query(
            cliInput({ from: "items", id: "race", limit: "all", output }),
          ),
        );
        yield* held.reached;
        if (hold === "end") yield* exportOpened;
        const requested = yield* service.cancel("race");
        yield* held.open;
        const settled = yield* Fiber.await(running);
        const cancelResult = yield* service.cancel("race");
        const runningJobs = yield* service.runningJobs;
        const names = yield* files(dirname(output));
        expect({
          requested,
          exit: Exit.isSuccess(settled)
            ? { ok: (JSON.parse(settled.value) as { ok: boolean }).ok }
            : Cause.squash(settled.cause),
          cancelResult,
          runningJobs,
          leases: leases(),
          temporary: temporary(names),
          published: names.includes("race.json"),
        }).toMatchObject({
          requested: true,
          exit:
            outcome === "answered"
              ? { ok: true }
              : {
                  _tag: "QueryCancelled",
                  message: queryCancelledText("race"),
                },
          cancelResult: false,
          runningJobs: 0,
          leases: 0,
          temporary: [],
          published: outcome === "answered",
        });
      }),
  );

  it.effect("keeps the query of another vault with the same ID running", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ storage: "temp-directory" });
      seedBulkLibrary(scenario.sqlite, 6000);
      const first = yield* harness(scenario);
      const second = yield* harness(scenario);
      const output = join(dirname(scenario.path), "second.json");
      const cancelled = yield* started(
        first.service.query(cliInput({ from: "items", ...bulk, id: "job" })),
      );
      const kept = yield* started(
        second.service.query(
          cliInput({ from: "items", ...bulk, id: "job", output }),
        ),
      );

      const cancelResult = yield* first.service.cancel("job");
      expect(cancelResult).toBe(true);
      const error = yield* Effect.flip(Fiber.join(cancelled));
      expect(error).toMatchObject({
        _tag: "QueryCancelled",
        message: queryCancelledText("job"),
      });

      const keptResult = yield* Fiber.join(kept);
      expect(JSON.parse(keptResult)).toMatchObject({
        ok: true,
        returnedCount: 6000,
      });
    }),
  );

  it.effect("cancels every named query on unload and frees their IDs", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ storage: "temp-directory" });
      seedBulkLibrary(scenario.sqlite, 2000);
      const { service, leases, unload } = yield* harness(scenario);
      const runs = yield* Effect.forEach(
        ["a", "b", "c"],
        (id) =>
          started(service.query(cliInput({ from: "items", ...bulk, id }))),
        { concurrency: 1 },
      );

      yield* unload;

      for (const run of runs) {
        const error = yield* Effect.flip(Fiber.join(run));
        expect(error).toMatchObject({
          _tag: "QueryCancelled",
          message: "The query was cancelled.",
        });
      }
      expect(leases()).toBe(0);
      for (const id of ["a", "b", "c"]) {
        const cancelResult = yield* service.cancel(id);
        expect(cancelResult).toBe(false);
      }
    }),
  );

  it.effect(
    "unloads after active jobs release their connections and leases",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 2000);
        const { service, leases, unload } = yield* harness(scenario);
        const running = yield* started(
          service.query(cliInput({ from: "items", ...bulk })),
        );

        yield* unload;

        const error = yield* Effect.flip(Fiber.join(running));
        expect(error).toMatchObject({
          _tag: "QueryCancelled",
          message: "The query was cancelled.",
        });
        expect(leases()).toBe(0);
        const runningJobs = yield* service.runningJobs;
        expect(runningJobs).toBe(0);
        const unloadedError = yield* Effect.flip(
          service.query(cliInput({ from: "items" })),
        );
        expect(unloadedError).toMatchObject({
          _tag: "QueryCancelled",
          message: "The query was cancelled.",
        });
      }),
  );

  it.effect(
    "answers query-id-in-use to one of two calls that claim one id at once",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        const { service, leases } = yield* harness(scenario);
        const call = json(
          service.query(cliInput({ from: "items", id: "same", limit: "1" })),
        );

        const answers = yield* Effect.all([call, call], {
          concurrency: "unbounded",
        });

        expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
        expect(answers.find((answer) => !answer.ok)).toMatchObject({
          diagnostic: { code: "query-id-in-use" },
        });
        expect(leases()).toBe(0);
      }),
  );
});

it.effect(
  "resolves the file of each Attachment that an Annotation Query projects",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({
        storage: "temp-directory",
        annotations: true,
      });
      const { service, leases } = yield* harness(scenario);
      const directory = join(dirname(scenario.path), "storage", "PDF2LIVE");
      yield* Effect.promise(() => mkdir(directory, { recursive: true }));
      yield* Effect.promise(() =>
        writeFile(join(directory, "exact.pdf"), "fixture"),
      );
      const result = yield* json(
        service.query(
          cliInput({
            from: "annotations",
            filter: 'item.indexedKey == "ART2FULL"',
            limit: "all",
          }),
        ),
      );
      expect(
        result.rows.find((row) => row.indexedKey === "ANN2HGHT")?.values
          .attachment,
      ).toMatchObject({ path: join(directory, "exact.pdf"), exists: true });
      expect(leases()).toBe(0);
    }),
);

it.effect.each([
  ['type == "image" AND hasExcerptImage', "invalid-filter", "AND"],
  ['pageLable == "1"', "unknown-field", "pageLable"],
  ['item.Title == "paper"', "unknown-field", "item.Title"],
  ['item.creators.lastName == "Hopper"', "unknown-property", "lastName"],
  ["text.contains(1)", "wrong-argument-type", "1"],
  [
    'item.custom["reviewStatus"] == "done"',
    "unknown-field",
    'item.custom["reviewStatus"]',
  ],
] as const)(
  "renders Annotation filter faults through the worker: %s",
  ([filter, code, at]) =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ annotations: true });
      const { service } = yield* harness(scenario);
      const result = yield* json(
        service.query(cliInput({ from: "annotations", filter })),
      );
      expect(result).toMatchObject({
        contractVersion: 4,
        command: "zotlit:query",
        ok: false,
        diagnostic: {
          code,
          severity: "error",
          location: { argument: "filter" },
          excerpt: { at },
        },
      });
      expect(result.diagnostic.report[0]).toBe(result.diagnostic.message);
      expect(result.diagnostic.report.at(-1)).toBe(result.diagnostic.hint);
    }),
);

it.effect(
  "writes Annotation warnings before rows in inline and exported results",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({
        storage: "temp-directory",
        annotations: true,
      });
      const { service } = yield* harness(scenario);
      const params = { filter: 'item.date.year == "2014"' };
      const inline = yield* service.query(
        cliInput({ from: "annotations", ...params }),
      );
      expect(JSON.parse(inline)).toMatchObject({
        warnings: [
          { code: "never-true", suggestions: ["item.date.year == 2014"] },
        ],
        returnedCount: 0,
        rows: [],
      });
      expect(inline.indexOf('"warnings"')).toBeLessThan(
        inline.indexOf('"rows"'),
      );
      const output = join(dirname(scenario.path), "warning-annotations.json");
      const receipt = yield* service.query(
        cliInput({ from: "annotations", ...params, output }),
      );
      const text = yield* readText(output);
      for (const answer of [receipt, text])
        expect(JSON.parse(answer)).toMatchObject({
          warnings: [
            {
              code: "never-true",
              suggestions: [],
              hint: stringContaining("No correction"),
            },
          ],
        });
      expect(text.indexOf('"warnings"')).toBeLessThan(text.indexOf('"rows"'));
    }),
);

it.effect.each([
  [{ fields: '["pageLable"]' }, "fields[0]", "fields='[\"pageLabel\"]'"],
  [{ fields: '["item.Title"]' }, "fields[0]", "fields='[\"item.title\"]'"],
  [
    { fields: JSON.stringify(['item.custom["Review.Status"]']) },
    "fields[0]",
    'fields=\'["item.custom[\\"review.status\\"]"]\'',
  ],
  [
    { sort: '[{"field":"pageIndx","direction":"asc"}]' },
    "sort[0].field",
    'sort=\'[{"field":"pageIndex","direction":"asc"}]\'',
  ],
] as const)(
  "corrects Annotation request names in their JSON arguments: %j",
  ([params, path, suggestion]) =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ annotations: true });
      const { service } = yield* harness(scenario);
      const jsonResult = yield* json(
        service.query(cliInput({ from: "annotations", ...params })),
      );
      expect(jsonResult).toMatchObject({
        ok: false,
        diagnostic: { location: { path }, suggestions: [suggestion] },
      });
    }),
);

it.effect("describes all three Query Datasets once when from is omitted", () =>
  Effect.gen(function* () {
    const scenario = yield* scenarioOf({
      storage: "temp-directory",
      annotations: true,
    });
    const { service } = yield* harness(scenario);
    const result = yield* json(service.schema(cliInput({})));
    expect(result).toMatchObject({
      contractVersion: 4,
      command: "zotlit:query-schema",
      ok: true,
    });
    expect(Object.keys(result.defaults)).toEqual([
      "items",
      "attachments",
      "annotations",
    ]);
    expect(Object.keys(result.datasets)).toEqual([
      "items",
      "attachments",
      "annotations",
    ]);
    expect(
      result.customFields.filter(
        (field: { name: string }) => field.name === "review.status",
      ),
    ).toHaveLength(1);
    const selected = yield* json(
      service.schema(cliInput({ from: "annotations" })),
    );
    expect(Object.keys(selected.defaults)).toEqual(["annotations"]);
    expect(Object.keys(selected.datasets)).toEqual(["annotations"]);
    expect(selected.datasets.annotations?.fields).toContain("item.title");
  }),
);

it.effect(
  "names the custom fields of the active source for the expression editors",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({
        storage: "temp-directory",
        annotations: true,
      });
      const { service } = yield* harness(scenario);
      const customFieldNames = yield* service.customFieldNames;
      expect(customFieldNames).toContain("review.status");
    }),
);

it.effect(
  "returns Attachment rows and narrows the live schema to Attachments",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({
        storage: "temp-directory",
        annotations: true,
      });
      const { service } = yield* harness(scenario);
      const jsonResult = yield* json(
        service.query(
          cliInput({
            from: "attachments",
            filter: 'linkMode == "linked_file" && !exists',
            fields: "title,library,item.title",
          }),
        ),
      );
      expect(jsonResult).toMatchObject({
        ok: true,
        request: { from: "attachments" },
        returnedCount: 1,
        rows: [
          {
            indexedKey: "PDF2LINK",
            itemIndexedKey: "ART2FULL",
            values: {
              title: "linkedAttachment",
              library: "personal",
              "item.title": "Exact Matching in Literature Review",
            },
          },
        ],
      });
      const schema = yield* json(
        service.schema(cliInput({ from: "attachments" })),
      );
      expect(Object.keys(schema.datasets)).toEqual(["attachments"]);
      expect(Object.keys(schema.defaults)).toEqual(["attachments"]);
      expect(schema.datasets.attachments).toMatchObject({
        customPrefix: "item.",
      });
      expect(schema.defaults.attachments?.fields).toEqual([
        "title",
        "contentType",
        "linkMode",
        "path",
        "exists",
        "item.title",
        "item.citationKey",
      ]);
    }),
);

it.effect(
  "discovers Collection values through the query worker and reports invalid arguments",
  () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf();
      const { service } = yield* harness(scenario);
      const jsonResult = yield* json(
        service.values(cliInput({ kind: "collections", match: "thesis" })),
      );
      expect(jsonResult).toMatchObject({
        contractVersion: 4,
        command: "zotlit:query-values",
        ok: true,
        identity: { source: { id: "captured-source" } },
        values: [{ library: "personal", values: ["Thesis", "Thesis/Methods"] }],
      });
      const invalid = yield* json(service.values(cliInput({})));
      expect(invalid).toMatchObject({
        ok: false,
        diagnostic: {
          code: "invalid-argument",
          details: { parameter: "kind" },
        },
      });
      expect(invalid.diagnostic.report.at(-1)).toBe(invalid.diagnostic.hint);
    }),
);

const bulkLibraries = {
  mode: "selected",
  libraries: [{ type: "group", groupID: BULK_LIBRARY.groupID }],
} as const;

describe("typed Query View call", () => {
  it.effect(
    "returns every matching row with no default limit and no size cap",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 6000);
        const { service, leases } = yield* harness(scenario);

        const outcome = yield* service.run({
          from: "items",
          libraries: bulkLibraries,
          fields: ["title", "tags", "dateModified"],
        });

        expect(outcome.kind).toBe("result");
        if (outcome.kind !== "result") return;
        const { result } = outcome;
        expect(result).toMatchObject({ returnedCount: 6000, truncated: false });
        expect(result.groups).toBeUndefined();
        expect(result.rows).toHaveLength(6000);
        expect(result.rows?.[0]).toEqual({
          indexedKey: `${bulkItemKey(5999)}g${BULK_LIBRARY.groupID}`,
          values: {
            title: "Bulk item 05999",
            tags: [{ name: "bulk", type: "manual" }],
            dateModified: "2021-01-01T01:39:59Z",
          },
        });
        expect(leases()).toBe(0);
      }),
  );

  it.effect("counts every match beside the rows that a limit returns", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ storage: "temp-directory" });
      seedBulkLibrary(scenario.sqlite, 300);
      const { service } = yield* harness(scenario);

      const outcome = yield* service.run({
        from: "items",
        libraries: bulkLibraries,
        fields: ["title"],
        filter: 'tags.contains("bulk-fifth")',
        limit: 7,
      });

      expect(outcome.kind).toBe("result");
      if (outcome.kind !== "result") return;
      expect(outcome.result).toMatchObject({
        returnedCount: 7,
        matchedCount: 60,
        truncated: true,
      });
    }),
  );

  it.effect(
    "returns the groups with their value, their count and the total count",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 300);
        const { service } = yield* harness(scenario);

        const outcome = yield* service.run({
          from: "items",
          libraries: bulkLibraries,
          fields: ["title"],
          sort: [{ field: "title", direction: "asc" }],
          group: "tags[].name",
          limit: 2,
        });

        expect(outcome.kind).toBe("result");
        if (outcome.kind !== "result") return;
        const { result } = outcome;
        expect(result.rows).toBeUndefined();
        expect(result).toMatchObject({ totalCount: 300, truncated: true });
        expect(
          result.groups?.map(({ value, count, rows }) => ({
            value,
            count,
            titles: rows.map((row) => row.values.title),
          })),
        ).toEqual([
          {
            value: "bulk",
            count: 300,
            titles: ["Bulk item 00000", "Bulk item 00001"],
          },
          {
            value: "bulk-fifth",
            count: 60,
            titles: ["Bulk item 00000", "Bulk item 00005"],
          },
        ]);
      }),
  );

  it.effect("gives the diagnostic of zotlit:query as data", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ storage: "temp-directory" });
      const { service, leases } = yield* harness(scenario);
      const filter = 'titel == "Exact"';

      const outcome = yield* service.run({ from: "items", filter });
      const cli = yield* json(
        service.query(cliInput({ from: "items", filter })),
      );

      expect(cli.diagnostic).toMatchObject({
        code: "unknown-field",
        location: { argument: "filter" },
      });
      const { hint: _hint, report: _report, ...facts } = cli.diagnostic;
      expect(
        outcome.kind === "failed" && serializeReply(outcome.diagnostic),
      ).toMatchObject(facts);
      expect(leases()).toBe(0);

      const unavailable = yield* harness(scenario, {
        opener: () => {
          throw new Error("source closed");
        },
      });
      const unavailableOutcome = yield* unavailable.service.run({
        from: "items",
      });
      expect(unavailableOutcome).toMatchObject({
        kind: "failed",
        diagnostic: { code: "source-unavailable" },
      });
    }),
  );

  it.effect(
    "gives the form and the span of a search that the engine does not read in the diagnostic of the Query View",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        const { service } = yield* harness(scenario);

        const outcome = yield* service.run({
          from: "items",
          search: "author:Posner (memory OR tag:x)",
        });

        expect(outcome).toMatchObject({
          kind: "failed",
          diagnostic: {
            code: "invalid-search",
            form: "word-or-condition",
            location: { argument: "search", span: { from: 15, to: 30 } },
          },
        });
      }),
  );

  it.effect("binds this to the Query Context of the request", () =>
    Effect.gen(function* () {
      const scenario = yield* scenarioOf({ storage: "temp-directory" });
      seedBulkLibrary(scenario.sqlite, 30);
      const { service } = yield* harness(scenario);
      const item = `${bulkItemKey(7)}g${BULK_LIBRARY.groupID}`;
      const request = {
        from: "items",
        libraries: bulkLibraries,
        fields: ["title"],
        filter: "indexedKey == this.item.indexedKey",
      } as const;

      const bound = yield* service.run({ ...request, context: { item } });
      const unbound = yield* service.run(request);

      expect(bound).toMatchObject({
        kind: "result",
        result: {
          returnedCount: 1,
          rows: [{ indexedKey: item, values: { title: "Bulk item 00007" } }],
        },
      });
      expect(unbound).toMatchObject({
        kind: "failed",
        diagnostic: { code: "unbound-context" },
      });
    }),
  );

  it.effect(
    "leaves out each wrong Formula with its Diagnostic, and gives no warning for an unread Formula",
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(scenario.sqlite, 3);
        const { service } = yield* harness(scenario);
        const request = {
          from: "items",
          libraries: bulkLibraries,
          fields: ["title", "formula.year", "formula.next", "formula.short"],
          formulas: {
            year: "dat.year",
            next: "formula.year + 1",
            short: "title.slice(0, 4)",
            unused: "title",
          },
        } as const;

        const outcome = yield* service.run(request);

        expect(outcome.kind).toBe("result");
        if (outcome.kind !== "result") return;
        expect(outcome.result.returnedCount).toBe(3);
        expect(outcome.result.rows![0]!.values).toMatchObject({
          "formula.short": "Bulk",
        });
        expect(outcome.result.warnings).toEqual([]);
        expect(
          Object.fromEntries(
            Object.entries(outcome.result.formulaDiagnostics ?? {}).map(
              ([name, { code }]) => [name, code],
            ),
          ),
        ).toEqual({ year: "unknown-property", next: "reads-faulted-formula" });

        const filtered = yield* service.run({
          ...request,
          filter: "formula.next > 2000",
        });
        expect(
          filtered.kind === "failed" &&
            serializeReply(filtered.diagnostic).message,
        ).toBe("The filter reads formula.next, which has a mistake.");
        expect(filtered).toMatchObject({
          kind: "failed",
          diagnostic: {
            code: "reads-faulted-formula",
            location: { argument: "filter" },
          },
          formulaDiagnostics: {
            year: { code: "unknown-property" },
            next: { code: "reads-faulted-formula" },
          },
        });
      }),
  );
});

describe("QueryHandle", () => {
  const request = {
    from: "items",
    libraries: bulkLibraries,
    fields: ["title", "tags", "dateModified"],
  } as const;

  async function handleOver(scenario: ScenarioDatabase<NodeDatabaseClient>) {
    await using stack = new AsyncDisposableStack();
    const { state, entered, wrap } = counter();
    const reads = stack.use(
      inProcessReadsService(sharedClientOpener(scenario.db), {
        wrap,
        handlers: { queryJobs: queryJobRunner },
      }),
    );
    const { handle } = await buildQueryService(
      {
        reads: reads.reads,
        source: SOURCE(scenario),
        effective: () => MY_LIBRARY_SCOPE,
      },
      stack,
    );
    const owned = stack.move();
    return {
      handle,
      jobs: () => state.jobs,
      entered: (n: number) => Effect.runPromise(reach(entered, n)),
      leases: () => state.leases,
      [Symbol.asyncDispose]: () => owned.disposeAsync(),
    };
  }

  it("stops an aborted call with a cancelled outcome and keeps other queries running", async () => {
    using scenario = openScenarioDatabase(connectClient, {
      storage: "temp-directory",
    });
    seedBulkLibrary(scenario.sqlite, 20000);
    await using h = await handleOver(scenario);
    const signal = () => new AbortController().signal;
    const cancel = new AbortController();
    const queued = new AbortController();

    const running = h.handle.run(request, cancel.signal);
    const other = h.handle.run({ ...request, limit: 100 }, signal());
    const waiting = h.handle.run({ ...request, limit: 1 }, queued.signal);
    await h.entered(3);
    expect(h.jobs()).toHaveLength(3);
    queued.abort();
    cancel.abort();

    expect(await running).toEqual({ kind: "cancelled" });
    expect(await waiting).toEqual({ kind: "cancelled" });
    expect(await other).toMatchObject({
      kind: "result",
      result: { returnedCount: 100 },
    });
    expect(h.leases()).toBe(0);
    expect(h.handle.runningJobs).toBe(0);
    expect(
      await h.handle.run({ ...request, limit: 1 }, signal()),
    ).toMatchObject({ kind: "result", result: { returnedCount: 1 } });
  });

  it("answers a call after the unload with a cancelled outcome and no custom fields", async () => {
    using scenario = openScenarioDatabase(connectClient, {
      storage: "temp-directory",
    });
    const h = await handleOver(scenario);
    await h[Symbol.asyncDispose]();
    const signal = new AbortController().signal;

    expect(await h.handle.run(request, signal)).toEqual({ kind: "cancelled" });
    expect(await h.handle.customFieldNames(signal)).toEqual([]);
  });
});

it.effect("tells a Query View of a Use recorded after it subscribes", () =>
  Effect.gen(function* () {
    const ledger = yield* SubscriptionRef.make<Ledger>({});
    const layer = layerTestQueryService(
      {
        reads: readsAnswering({}),
        source: {
          sourceId: "captured-source",
          databasePath: "",
          dataDir: "",
          baseAttachmentPath: null,
        },
      },
      Layer.mock(UseLedger, { changes: SubscriptionRef.changes(ledger) }),
    );
    yield* Effect.gen(function* () {
      const service = yield* QueryService;
      const changed = yield* Effect.forkChild(Stream.runHead(service.changed), {
        startImmediately: true,
      });
      expect(changed.pollUnsafe()).toBeUndefined();

      yield* SubscriptionRef.set(ledger, {
        AAAAAAAB: { instant: DateTime.makeUnsafe(0), kind: "opened" },
      });
      const changedResult = yield* Fiber.join(changed);
      expect(changedResult).toEqual(Option.some(undefined));
    }).pipe(Effect.provide(layer));
  }),
);

for (const [reason, code, hint] of [
  ["queue", "online-read-busy", "in progress"],
  ["record", "online-record-too-large", "A record exceeds"],
  ["request", "online-request-too-large", "The request exceeds"],
] as const) {
  it.effect(
    `reports an online ${reason} refusal in both the Query View and CLI`,
    () =>
      Effect.gen(function* () {
        const service = yield* QueryService;
        const view = yield* service.run({ from: "items" });
        const cli = yield* json(service.query(cliInput({ from: "items" })));
        expect(view).toMatchObject({ kind: "failed", diagnostic: { code } });
        expect(cli.diagnostic).toMatchObject({
          code,
          hint: stringContaining(hint),
        });
        expectDescription(cli.diagnostic);
        if (reason === "request")
          expect(cli.diagnostic.message).toContain("request");
      }).pipe(
        Effect.provide(
          layerTestQueryService({
            reads: readsAnswering({
              ItemQuery: () => Effect.fail(ReadTooLarge.make({ reason })),
              QueryAnswer: () => Stream.fail(ReadTooLarge.make({ reason })),
            }),
            source: {
              sourceId: "online",
              databasePath: "",
              dataDir: "",
              baseAttachmentPath: null,
            },
          }),
        ),
      ),
  );
}

for (const [titleLength, code, hint] of [
  [1_050_000, "online-record-too-large", "A record exceeds"],
  [10_000, "online-result-too-large", "The result exceeds"],
] as const) {
  it.effect(
    `delivers the Worker's ${code} refusal through the Item Query RPC`,
    () =>
      Effect.gen(function* () {
        const scenario = yield* scenarioOf({ storage: "temp-directory" });
        seedBulkLibrary(
          scenario.sqlite,
          code === "online-record-too-large" ? 1 : 300,
        );
        scenario.sqlite
          .prepare(
            "update itemDataValues set value = value || ? where value like 'Bulk item %'",
          )
          .run("a".repeat(titleLength));
        for (const mib of [32, 64, 128]) {
          const budgetBytes = mib * 1024 ** 2;
          const { service } = yield* harness(scenario, {
            queryJobs: {
              ...queryJobRunner,
              run: (job, read) =>
                queryJobRunner.run(job, { ...read, budgetBytes }),
            },
          });
          const result = yield* service.run({
            from: "items",
            libraries: bulkLibraries,
            fields: ["title"],
            sort: [{ field: "title", direction: "asc" }],
            limit: null,
          });
          expect(result.kind).toBe("failed");
          if (result.kind === "failed")
            expect(serializeReply(result.diagnostic)).toMatchObject({
              code,
              hint: stringContaining(hint),
            });
        }
      }).pipe(Effect.scoped),
  );
}

it.effect.each<{ args: Record<string, string>; detail: string }>([
  {
    args: {
      filter: "/a/ii.matches(title)",
      sort: '[{"field":"key","direction":"des"}]',
    },
    detail: "regular expression",
  },
  { args: { library: '["personal",null]' }, detail: "library[1]" },
  {
    args: {
      sort: '[{"field":"title","direction":"des"},{"field":"key","direction":"as"}]',
    },
    detail: "sort[1].direction",
  },
])("reports $detail from structured query facts", ({ args, detail }) =>
  Effect.gen(function* () {
    const scenario = yield* scenarioOf();
    const { service } = yield* harness(scenario);
    const { diagnostic } = yield* json(service.query(cliInput(args)));
    const { message, report, hint } = diagnostic;
    expect(report.join(" ")).toContain(detail);
    expect(report.join(" ")).not.toMatch(
      /RegExp constructor|Invalid type: Expected/iu,
    );
    expect(report[0]).toBe(message);
    expect(report.at(-1)).toBe(hint);
  }),
);
