import type {
  QueryFixture,
  QueryFixtureOptions,
} from "#__fixtures__/item-query.ts";
import type {
  QueryViewOutcome,
  QueryViewRequest,
} from "#worker/item-query/query-view.ts";
import type { WorkerMeasurement } from "#worker/item-query/trace.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Queue, Stream } from "effect";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CliData } from "obsidian";
import { afterAll, beforeAll, describe, expect } from "vitest";

import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { ItemQueryStatementObserver } from "@zotlit/db/item-query";
import { PARITY_USER } from "@zotlit/db/replica/parity-pair";
import reports from "@zotlit/item-query/diagnostic-reports.json" with { type: "json" };
import { ItemMatchQuery } from "@zotlit/notes/core/profile-selection/item-matches.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { anyOf } from "@zotlit/shared/__fixtures__/matchers";
import {
  onlineReadLimits,
  workerMemoryBudgetBytes,
} from "@zotlit/shared/worker-memory";
import { openScenarioApi } from "@zotlit/web-library/fake-zotero-api/scenario";
import type { ScenarioApi } from "@zotlit/web-library/fake-zotero-api/scenario";
import {
  seedItemKey,
  seedLibrary,
} from "@zotlit/web-library/fake-zotero-api/seed";
import {
  fileConfig,
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { webApiReadsService } from "@zotlit/zotero-reads/__fixtures__/web-api-reads.ts";
import { fakeApiFetch } from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { QueryJobRunner } from "@zotlit/zotero-reads/worker/handlers.ts";

import { nodeExportFiles } from "./export-files-node.ts";
import { queryJobRunner } from "./job.ts";

import { buildQueryService } from "#__fixtures__/item-query.ts";
import { parseQueryFile } from "#core/query-view/query-file.ts";
import { searchAnnotations } from "#desktop/annotation-suggest/annotation-search.ts";
import { layerItemMatchQuery } from "#obsidian/item-query/item-matches.ts";
import { QueryService } from "#obsidian/item-query/service.ts";
import { readEveryRow } from "#obsidian/query-view/atoms.ts";
import {
  readerFailureText,
  readerWarningText,
} from "#obsidian/query-view/reader-failure.ts";
import { ViewPlanner } from "#obsidian/query-view/view-plan/view-plan.ts";
import { makeQueryJobRunner } from "#worker/item-query/job.ts";
import { serializeReply } from "#worker/item-query/render.ts";

const withoutState = (outcome: QueryViewOutcome) =>
  outcome.kind === "result"
    ? { ...outcome, result: { ...outcome.result, libraryState: undefined } }
    : outcome;

const SHELL_FORM = /zotlit:|[a-z][\w-]*='|[a-z][\w-]*=<|\blibrary=/;

interface Sources {
  readonly file: QueryFixture;
  readonly web: QueryFixture;
}

let sourceReads: Record<keyof Sources, ZoteroReadsApi>;
let build: (
  reads: ZoteroReadsApi,
  exportFiles?: QueryFixtureOptions["exportFiles"],
) => Promise<QueryFixture>;

let stack: AsyncDisposableStack;
let scenario: ScenarioApi;
let sources: Sources;

beforeAll(async () => {
  stack = new AsyncDisposableStack();
  scenario = stack.use(openScenarioApi());
  const desktop = scenario.pair.desktop;
  const source = {
    sourceId: "captured-source",
    databasePath: desktop.path,
    dataDir: dirname(desktop.path),
    baseAttachmentPath: join(dirname(desktop.path), "linked"),
  };
  const fileReads = stack.use(
    inProcessReadsService(
      sharedClientOpener(desktop.db as NodeDatabaseClient),
      {
        handlers: { queryJobs: queryJobRunner },
        config: fileConfig(desktop.path, source.sourceId),
      },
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
  build = (reads, exportFiles) =>
    buildQueryService(
      {
        reads,
        pluginVersion: "2.2.0-beta.2",
        source,
        effective: () => MY_LIBRARY_SCOPE,
        vaultName: "Online library",
        basePath: dirname(desktop.path),
        ...(exportFiles ? { exportFiles } : {}),
      },
      stack,
    );
  sources = {
    file: await build(fileReads.reads),
    web: await build(webReads.reads),
  };
  sourceReads = { file: fileReads.reads, web: webReads.reads };
});

afterAll(() => stack.disposeAsync());

const run = (fixture: QueryFixture, request: QueryViewRequest) =>
  fixture.handle.run(request, new AbortController().signal);

const rowCount = (outcome: QueryViewOutcome) =>
  outcome.kind === "result" ? (outcome.result.rows ?? []).length : -1;

const both = async <A>(read: (fixture: QueryFixture) => Promise<A>) => ({
  file: await read(sources.file),
  web: await read(sources.web),
});

describe("ZotLit Query over the online library", () => {
  it.effect(
    "answers zotlit:query, zotlit:query-values and zotlit:query-schema inline with the same pretty envelope for each source",
    () =>
      Effect.gen(function* () {
        const answers = ({ service }: QueryFixture) =>
          Effect.all(
            [
              service.query(
                cliInput({
                  limit: "all",
                  fields: '["title","creators","tags"]',
                }),
              ),
              service.query(cliInput({ fields: '["notAField"]' })),
              service.query(cliInput({ library: "group:999999" })),
              service.values(
                cliInput({ kind: "tags", library: "all", limit: "all" }),
              ),
              service.schema(cliInput({})),
            ],
            { concurrency: 1 },
          );
        const withoutIdentity = (text: string) => {
          const { identity: _, ...rest } = JSON.parse(text) as Record<
            string,
            unknown
          >;
          return rest;
        };
        const file = yield* answers(sources.file);
        const web = yield* answers(sources.web);

        for (const text of [...file, ...web])
          expect(text).toBe(JSON.stringify(JSON.parse(text), null, 2));
        expect(web.map((text) => withoutIdentity(text).ok)).toEqual([
          true,
          false,
          false,
          true,
          true,
        ]);
        expect(web.map(withoutIdentity)).toEqual(file.map(withoutIdentity));
      }),
  );

  it.effect(
    "names the online library, not the local Zotero database, as the source of its answer",
    () =>
      Effect.gen(function* () {
        const identityOf = (fixture: QueryFixture) =>
          Effect.map(
            fixture.service.query(cliInput({ limit: "1" })),
            (text) =>
              (JSON.parse(text) as { identity: { source: unknown } }).identity
                .source,
          );
        const identity = yield* identityOf(sources.web);
        expect(identity).toEqual({
          kind: "web-api",
          id: `web-api:${PARITY_USER.userID}`,
          userID: PARITY_USER.userID,
          username: PARITY_USER.username,
        });
        const fileIdentity = yield* identityOf(sources.file);
        expect(fileIdentity).toEqual({
          kind: "file",
          id: "captured-source",
          databasePath: scenario.pair.desktop.path,
        });
      }),
  );

  it("gives a Query View the rows of the local Zotero database, by Indexed Key", async () => {
    const outcomes = await both((fixture) =>
      run(fixture, {
        from: "items",
        filter: "date.year >= 2000",
        fields: ["title", "date", "creators", "tags", "itemType"],
        sort: [{ field: "title", direction: "asc" }],
        libraries: { mode: "all" },
      }),
    );
    expect(rowCount(outcomes.web)).toBeGreaterThan(1);
    expect(withoutState(outcomes.web)).toEqual(withoutState(outcomes.file));
  });

  it("passes the current search rows of the replica to the library page, which reads the activity index", async () => {
    const readers: string[] = [];
    const observe = ItemQueryStatementObserver;
    const runner = makeQueryJobRunner({ meter: {} });
    const observed: QueryJobRunner = {
      ...runner,
      run: (job, read) =>
        runner.run(job, read).pipe(
          Effect.provideService(observe, (statement) => {
            readers.push(statement.reader);
          }),
        ),
      answer: (job, read) =>
        runner.answer(job, read).pipe(
          Stream.provideService(observe, (statement) => {
            readers.push(statement.reader);
          }),
        ),
    };
    const webReads = stack.use(
      webApiReadsService(
        {
          api: scenario.api,
          key: scenario.key,
          fetch: fakeApiFetch(scenario.api),
        },
        { queryJobs: observed },
      ),
    );
    const fixture = await build(webReads.reads);
    const request: QueryViewRequest = {
      from: "items",
      fields: ["title", "lastActivity", "lastActivitySource"],
      sort: [{ field: "lastActivity", direction: "desc" }],
      limit: 3,
      libraries: { mode: "all" },
    };
    const outcome = await run(fixture, request);
    expect(rowCount(outcome)).toBe(3);
    expect(readers).toContain("top-papers-by-activity");
    expect(readers).not.toContain("scan-page");
    expect(withoutState(outcome)).toEqual(
      withoutState(await run(sources.file, request)),
    );
  });

  it("gives the annotations dataset of the local Zotero database", async () => {
    const outcomes = await both((fixture) =>
      run(fixture, {
        from: "annotations",
        fields: ["type", "text", "comment", "color", "pageLabel", "tags"],
        sort: [{ field: "dateAdded", direction: "asc" }],
        libraries: { mode: "all" },
      }),
    );
    expect(rowCount(outcomes.web)).toBeGreaterThan(1);
    expect(withoutState(outcomes.web)).toEqual(withoutState(outcomes.file));
  });

  it("finds the same annotations for the Annotation Suggester", async () => {
    const hits = await both(async (fixture) =>
      (await searchAnnotations(fixture.handle, "a", {
        signal: new AbortController().signal,
        limit: 50,
      }))!.map((hit) => hit.key),
    );
    expect(hits.web).toEqual(["ANN2LINK", "ANN2HGHT", "ANN2UNDR"]);
    expect(hits.web).toEqual(hits.file);
  });

  it.effect("tests the Profile Matches of a literature note", () =>
    Effect.gen(function* () {
      const matchesOf = (fixture: QueryFixture) =>
        Effect.gen(function* () {
          const query = yield* ItemMatchQuery;
          const result = yield* query.matches(
            [
              { key: "ART2FULL", groupID: null },
              { key: "BK2MNTH2", groupID: null },
            ],
            ['itemType == "book"', "date.year >= 2020"],
          );
          return result.kind === "result"
            ? Object.fromEntries(
                [...result.byKey].map(([key, { matched }]) => [key, matched]),
              )
            : result;
        }).pipe(
          Effect.provide(
            layerItemMatchQuery.pipe(
              Layer.provide(Layer.succeed(QueryService, fixture.service)),
            ),
          ),
        );
      const web = yield* matchesOf(sources.web);
      expect(web).toEqual({
        ART2FULL: [false, true],
        BK2MNTH2: [true, false],
      });
      const matches = yield* matchesOf(sources.file);
      expect(web).toEqual(matches);
    }),
  );

  it("lists the custom field names of the local Zotero database", async () => {
    const names = await both((fixture) =>
      fixture.handle.customFieldNames(new AbortController().signal),
    );
    expect(names).toEqual({ file: [], web: [] });
  });

  it("reports each attachment file as absent", async () => {
    const outcome = await run(sources.web, {
      from: "attachments",
      fields: ["path", "exists"],
      libraries: { mode: "all" },
    });
    if (outcome.kind !== "result") throw new Error(outcome.kind);
    const rows = outcome.result.rows ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.values.exists))).toEqual(
      new Set([false]),
    );
  });

  const exportFolder = Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "zotlit-online-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const names = (folder: string) =>
    Effect.promise(async () => (await readdir(folder)).sort());
  const bytesOf = (path: string) => Effect.promise(() => readFile(path));
  const EXPORTED = { limit: "all", fields: '["title","creators","tags"]' };

  it.effect(
    "the online library writes the same file as the Zotero file source",
    () =>
      Effect.gen(function* () {
        const folder = yield* exportFolder;
        const written: Record<string, Record<keyof Sources, Uint8Array>> = {};
        for (const format of ["json", "csv", "tsv"] as const) {
          const files = {} as Record<keyof Sources, Uint8Array>;
          for (const name of ["file", "web"] as const) {
            const output = join(folder, `${name}.${format}`);
            const queryResult = yield* sources[name].service.query(
              cliInput({
                ...EXPORTED,
                format,
                output,
              }),
            );
            const receipt = JSON.parse(queryResult) as Record<string, unknown>;
            files[name] = yield* bytesOf(output);
            expect(receipt).toMatchObject({
              ok: true,
              file: { path: output, bytes: files[name].byteLength, format },
            });
            expect(receipt).not.toHaveProperty("rows");
          }
          written[format] = files;
        }
        for (const format of ["csv", "tsv"])
          expect(Buffer.from(written[format]!.web)).toEqual(
            Buffer.from(written[format]!.file),
          );
        const withoutIdentity = (bytes: Uint8Array) => {
          const { identity: _, ...rest } = JSON.parse(
            Buffer.from(bytes).toString("utf8"),
          ) as Record<string, unknown>;
          return rest;
        };
        expect(withoutIdentity(written.json!.web)).toEqual(
          withoutIdentity(written.json!.file),
        );
        const expectResult = expect(
          Buffer.from(written.json!.web).toString("utf8"),
        );
        const queryResult = yield* sources.web.service.query(
          cliInput(EXPORTED),
        );
        expectResult.toBe(queryResult);
        const namesResult = yield* names(folder);
        expect(namesResult).toEqual(
          ["csv", "json", "tsv"]
            .flatMap((format) => [`file.${format}`, `web.${format}`])
            .sort(),
        );
      }).pipe(Effect.scoped),
  );

  it.effect.each(["file", "web"] as const)(
    "keeps an existing file, names a missing folder, and leaves no file for a failed query: %s",
    (name) =>
      Effect.gen(function* () {
        const { service } = sources[name];
        const folder = yield* exportFolder;
        const kept = join(folder, "kept.json");
        yield* Effect.promise(() => writeFile(kept, "keep this content"));
        const codeOf = (params: CliData) =>
          Effect.map(
            service.query(cliInput(params)),
            (text) =>
              (JSON.parse(text) as { diagnostic?: { code: string } }).diagnostic
                ?.code,
          );

        const code = yield* codeOf({ output: kept });
        expect(code).toBe("output-error");
        const bytes = yield* bytesOf(kept);
        expect(Buffer.from(bytes).toString("utf8")).toBe("keep this content");
        const missing = join(folder, "missing", "items.json");
        const missingCode = yield* codeOf({ output: missing });
        expect(missingCode).toBe("output-error");
        const missingFieldCode = yield* codeOf({
          output: missing,
          fields: '["notAField"]',
        });
        expect(missingFieldCode).toBe("unknown-field");
        const failedFileCode = yield* codeOf({
          output: join(folder, "failed.json"),
          fields: '["notAField"]',
        });
        expect(failedFileCode).toBe("unknown-field");
        const namesResult = yield* names(folder);
        expect(namesResult).toEqual(["kept.json"]);
      }).pipe(Effect.scoped),
  );

  it.effect.each(["file", "web"] as const)(
    "cancels an export by its id before the commit and leaves no file, and gives the receipt to a cancel after the commit: %s",
    (name) =>
      Effect.gen(function* () {
        const folder = yield* exportFolder;
        const reads = sourceReads[name];
        const streaming = yield* Deferred.make<void>();
        const held: ZoteroReadsApi = {
          ...reads,
          QueryAnswer: ((
            payload: Parameters<ZoteroReadsApi["QueryAnswer"]>[0],
            options?: { readonly streamBufferSize?: number },
          ) =>
            reads
              .QueryAnswer(payload, options)
              .pipe(
                Stream.take(2),
                Stream.concat(
                  Stream.fromEffect(
                    Deferred.succeed(streaming, undefined),
                  ).pipe(Stream.drain),
                ),
                Stream.concat(Stream.never),
              )) as ZoteroReadsApi["QueryAnswer"],
        };
        const before = yield* Effect.promise(() => build(held));
        const running = yield* Effect.forkChild(
          before.service.query(
            cliInput({
              ...EXPORTED,
              id: "export",
              output: join(folder, "cancelled.json"),
            }),
          ),
          { startImmediately: true },
        );
        yield* Deferred.await(streaming);
        const namesResult = yield* names(folder);
        expect(namesResult).toHaveLength(1);
        const cancelResult = yield* before.service.cancel("export");
        expect(cancelResult).toBe(true);
        const cancelled = yield* Fiber.await(running);
        expect(Exit.isFailure(cancelled)).toBe(true);
        const cancelledNames = yield* names(folder);
        expect(cancelledNames).toEqual([]);

        let late: QueryFixture | undefined;
        const after = yield* Effect.promise(() =>
          build(reads, (fs) => {
            const files = nodeExportFiles(fs);
            return {
              write: (path, document) =>
                Effect.tap(files.write(path, document), () =>
                  late!.service.cancel("late"),
                ),
            };
          }),
        );
        late = after;
        const output = join(folder, "late.json");
        const queryResult = yield* after.service.query(
          cliInput({
            ...EXPORTED,
            id: "late",
            output,
          }),
        );
        const receipt = JSON.parse(queryResult) as {
          ok: boolean;
          file?: { bytes: number };
        };
        expect(receipt).toMatchObject({
          ok: true,
          file: { bytes: (yield* bytesOf(output)).byteLength },
        });
        const lateNames = yield* names(folder);
        expect(lateNames).toEqual(["late.json"]);
        const lateCancel = yield* after.service.cancel("late");
        expect(lateCancel).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "answers export-unavailable on a device with no file capability, and sends no job",
    () =>
      Effect.gen(function* () {
        const folder = yield* exportFolder;
        let sent = 0;
        const reads = sourceReads.web;
        const counted: ZoteroReadsApi = {
          ...reads,
          QueryAnswer: ((
            payload: Parameters<ZoteroReadsApi["QueryAnswer"]>[0],
            options?: { readonly streamBufferSize?: number },
          ) =>
            Stream.unwrap(
              Effect.sync(() => {
                sent++;
                return reads.QueryAnswer(payload, options);
              }),
            )) as ZoteroReadsApi["QueryAnswer"],
        };
        const { service } = yield* Effect.promise(() =>
          build(counted, () => undefined),
        );
        const queryResult = yield* service.query(
          cliInput({
            output: join(folder, "online.json"),
          }),
        );
        expect(JSON.parse(queryResult)).toMatchObject({
          ok: false,
          diagnostic: {
            code: "export-unavailable",
            hint: "No correction. The host cannot write a file.",
            details: { parameter: "output" },
          },
        });
        expect(sent).toBe(0);
        const namesResult = yield* names(folder);
        expect(namesResult).toEqual([]);
        const inlineAnswer = yield* service.query(cliInput({ limit: "1" }));
        expect(JSON.parse(inlineAnswer)).toMatchObject({
          ok: true,
        });
        expect(sent).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.each([
    [
      "a library that the source does not hold",
      {
        from: "items",
        libraries: {
          mode: "selected",
          libraries: [{ type: "group", groupID: 999_999 }],
        },
      },
      "library-not-found",
    ],
    [
      "a filter that reads this.item with no bound Item",
      { from: "items", filter: "this.item == item" },
      "unbound-context",
    ],
  ] as const)(
    "gives a Query View the same failure for %s, with no command line hint",
    async (_name, request, code) => {
      const outcomes = await both((fixture) =>
        run(fixture, request as QueryViewRequest),
      );
      expect(withoutState(outcomes.web)).toEqual(withoutState(outcomes.file));
      for (const outcome of [outcomes.file, outcomes.web]) {
        if (outcome.kind !== "failed") throw new Error(outcome.kind);
        expect(outcome.diagnostic.code).toBe(code);
        for (const state of ["loading", "ready", "degraded"] as const) {
          const text = readerFailureText(serializeReply(outcome.diagnostic), {
            state,
            dbFileMissing: false,
          });
          expect(text).not.toMatch(SHELL_FORM);
        }
      }
    },
  );

  it("gives a reader text with no command line form for each fault of the golden diagnostic reports", async () => {
    const requests = [
      ...reports.map(({ name, request, ...entry }) => ({
        name,
        request: {
          from: "dataset" in entry ? entry.dataset : "items",
          ...request,
        } as QueryViewRequest,
      })),
      {
        name: "a filter that reads an undefined formula",
        request: { from: "items", filter: "formula.year > 2000" },
      },
    ];
    const shown: { name: string; code: string; text: string }[] = [];
    for (const { name, request } of requests) {
      const outcome = await run(sources.file, request as QueryViewRequest);
      if (outcome.kind === "failed")
        shown.push({
          name,
          code: outcome.diagnostic.code,
          text: readerFailureText(serializeReply(outcome.diagnostic), {
            state: "ready",
            dbFileMissing: false,
          }),
        });
      if (outcome.kind === "result")
        for (const warning of outcome.result.warnings)
          shown.push({
            name,
            code: warning.code,
            text: readerWarningText(serializeReply(warning)),
          });
    }
    expect(shown.length).toBeGreaterThan(70);
    expect(shown.filter(({ text }) => SHELL_FORM.test(text))).toEqual([]);
  });

  it.effect("measures an export and answers its receipt", () =>
    Effect.gen(function* () {
      const folder = yield* exportFolder;
      const output = join(folder, "measured.json");
      let measurement: WorkerMeasurement | undefined;
      const measureResult = yield* sources.web.service.measure(
        cliInput({ limit: "5", output }),
        {
          heap: false,
          completed: (report) => {
            measurement = report;
          },
        },
      );
      const receipt = JSON.parse(measureResult) as {
        ok: boolean;
        file?: { bytes: number };
      };
      expect(receipt).toMatchObject({
        ok: true,
        file: { bytes: (yield* bytesOf(output)).byteLength },
      });
      expect(measurement).toMatchObject({
        workerMs: anyOf(Number),
        engineMs: anyOf(Number),
      });
    }).pipe(Effect.scoped),
  );

  it.effect("measures a run with no heap figures", () =>
    Effect.gen(function* () {
      let measurement: WorkerMeasurement | undefined;
      const measureResult = yield* sources.web.service.measure(
        cliInput({ limit: "5" }),
        {
          heap: true,
          completed: (report) => {
            measurement = report;
          },
        },
      );
      const answer = JSON.parse(measureResult) as { ok: boolean };
      expect(answer.ok).toBe(true);
      expect(measurement).toMatchObject({
        workerMs: anyOf(Number),
        engineMs: anyOf(Number),
      });
      expect(measurement?.slices.length).toBeGreaterThan(0);
      expect(measurement).not.toHaveProperty("heap");
    }),
  );
});

describe("ZotLit Query over a large online library", () => {
  const ITEMS = 6000;
  const MODIFIED_DAYS = 30;
  const modifiedOn = (index: number) =>
    `2026-01-${String(1 + (index % MODIFIED_DAYS)).padStart(2, "0")}T10:00:00Z`;
  const SEEDED = { filter: 'title.contains("Seeded study")' };
  const LARGE = { limit: "all", fields: '["title","tags"]' };
  let large: QueryFixture;
  let gate:
    | {
        readonly answered: Queue.Queue<void>;
        readonly release: Deferred.Deferred<void>;
      }
    | undefined;
  let subscribed: Queue.Queue<void> | undefined;
  let chunkHold:
    | {
        readonly reading: Deferred.Deferred<void>;
        readonly release: Deferred.Deferred<void>;
      }
    | undefined;

  beforeAll(async () => {
    const seeded = stack.use(openScenarioApi());
    seedLibrary(seeded.api.user, { items: ITEMS });
    for (let index = 0; index < ITEMS; index++)
      seeded.api.user.updateItem(seedItemKey(index), {
        dateModified: modifiedOn(index),
      });
    const runner = makeQueryJobRunner({ meter: {} });
    const { reads } = stack.use(
      webApiReadsService(
        {
          api: seeded.api,
          key: seeded.key,
          fetch: fakeApiFetch(seeded.api),
        },
        {
          queryJobs: {
            ...runner,
            answer: (job, read) =>
              Stream.unwrap(
                Effect.sync(() => {
                  const held = gate;
                  if (held === undefined) return runner.answer(job, read);
                  Queue.offerUnsafe(held.answered, undefined);
                  return runner
                    .answer(job, read)
                    .pipe(Stream.tap(() => Deferred.await(held.release)));
                }),
              ),
          },
        },
      ),
    );
    const signalled: ZoteroReadsApi = {
      ...reads,
      QueryAnswer: ((
        payload: Parameters<ZoteroReadsApi["QueryAnswer"]>[0],
        options?: { readonly streamBufferSize?: number },
      ) =>
        Stream.unwrap(
          Effect.sync(() => {
            if (subscribed) Queue.offerUnsafe(subscribed, undefined);
            const held = chunkHold;
            const answer = reads.QueryAnswer(payload, options);
            const { job } = payload;
            if (
              held === undefined ||
              !("query" in job) ||
              job.query?.id !== "running"
            )
              return answer;
            let chunks = 0;
            return answer.pipe(
              Stream.tap((part) =>
                part._tag === "Chunk" && ++chunks === 2
                  ? Deferred.succeed(held.reading, undefined).pipe(
                      Effect.andThen(Deferred.await(held.release)),
                    )
                  : Effect.void,
              ),
            );
          }),
        )) as ZoteroReadsApi["QueryAnswer"],
    };
    large = await build(signalled);
  });

  const exportFolder = Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "zotlit-online-large-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const names = (folder: string) =>
    Effect.promise(async () => (await readdir(folder)).sort());
  const started = <A, E>(call: Effect.Effect<A, E>) =>
    Effect.forkChild(call, { startImmediately: true });
  const holdSlots = Effect.gen(function* () {
    const held = {
      answered: yield* Queue.unbounded<void>(),
      release: yield* Deferred.make<void>(),
    };
    const requests = yield* Queue.unbounded<void>();
    gate = held;
    subscribed = requests;
    yield* Effect.addFinalizer(() =>
      Deferred.succeed(held.release, undefined).pipe(
        Effect.andThen(
          Effect.sync(() => {
            gate = undefined;
            subscribed = undefined;
          }),
        ),
      ),
    );
    return { ...held, requests };
  });

  it.effect(
    "bounds an inline answer and exports every row of a large result",
    () =>
      Effect.gen(function* () {
        const folder = yield* exportFolder;
        const seededKeys = Array.from({ length: ITEMS }, (_, index) =>
          seedItemKey(index),
        ).sort();
        const queryResult = yield* large.service.query(
          cliInput({ ...LARGE, ...SEEDED }),
        );
        expect(JSON.parse(queryResult)).toMatchObject({
          ok: false,
          diagnostic: { code: "result-too-large" },
        });
        const output = join(folder, "large.json");
        const exportAnswer = yield* large.service.query(
          cliInput({
            ...LARGE,
            ...SEEDED,
            output,
          }),
        );
        const receipt = JSON.parse(exportAnswer) as {
          ok: boolean;
          returnedCount: number;
        };
        const file = yield* Effect.promise(() => readFile(output));
        const exported = JSON.parse(Buffer.from(file).toString("utf8")) as {
          rows: { indexedKey: string }[];
        };
        expect(receipt).toMatchObject({
          ok: true,
          returnedCount: seededKeys.length,
        });
        expect(exported.rows.map((row) => row.indexedKey).sort()).toEqual(
          seededKeys,
        );
        const namesResult = yield* names(folder);
        expect(namesResult).toEqual(["large.json"]);
      }).pipe(Effect.scoped),
  );

  const seededKeys = () =>
    Array.from({ length: ITEMS }, (_, index) => seedItemKey(index)).sort();

  it("gives a Query View with no limit every row of a large result", async () => {
    const outcome = await run(large, {
      from: "items",
      ...SEEDED,
      fields: ["title"],
      libraries: { mode: "all" },
      limit: null,
    });
    if (outcome.kind !== "result") throw new Error(outcome.kind);
    expect(outcome.result).toMatchObject({
      returnedCount: ITEMS,
      matchedCount: ITEMS,
      truncated: false,
    });
    expect(
      (outcome.result.rows ?? []).map((row) => row.indexedKey).sort(),
    ).toEqual(seededKeys());
  });

  it.effect(
    "answers limit=all inline with every row of a large result that fits the inline limit",
    () =>
      Effect.gen(function* () {
        const queryResult = yield* large.service.query(
          cliInput({
            ...SEEDED,
            limit: "all",
            fields: "[]",
          }),
        );
        const answer = JSON.parse(queryResult) as {
          ok: boolean;
          returnedCount: number;
          rows: { indexedKey: string }[];
        };
        expect(answer).toMatchObject({ ok: true, returnedCount: ITEMS });
        expect(answer.rows.map((row) => row.indexedKey).sort()).toEqual(
          seededKeys(),
        );
      }),
  );

  it.effect(
    "groups a large result by dateModified, one group for each modified date",
    () =>
      Effect.gen(function* () {
        const queryResult = yield* large.service.query(
          cliInput({
            ...SEEDED,
            group: "dateModified",
            limit: "all",
            fields: "[]",
          }),
        );
        const answer = JSON.parse(queryResult) as {
          ok: boolean;
          totalCount: number;
          groups: { value: string; count: number; rows: unknown[] }[];
        };
        expect(answer).toMatchObject({ ok: true, totalCount: ITEMS });
        expect(answer.groups.map(({ value }) => value).sort()).toEqual(
          Array.from({ length: MODIFIED_DAYS }, (_, day) => modifiedOn(day)),
        );
        for (const group of answer.groups) {
          expect(group.count).toBe(ITEMS / MODIFIED_DAYS);
          expect(group.rows).toHaveLength(ITEMS / MODIFIED_DAYS);
        }
      }),
  );

  it.effect(
    "cancels a queued export at once, and starts no answer for it",
    () =>
      Effect.gen(function* () {
        const folder = yield* exportFolder;
        const held = yield* holdSlots;
        const exportTo = (id: string) =>
          started(
            large.service.query(
              cliInput({
                ...LARGE,
                id,
                output: join(folder, `${id}.json`),
              }),
            ),
          );
        const first = yield* exportTo("first");
        const second = yield* exportTo("second");
        yield* Queue.take(held.answered);
        yield* Queue.take(held.answered);
        const queued = yield* exportTo("queued");
        yield* Queue.takeBetween(held.requests, 3, 3);

        const cancelResult = yield* large.service.cancel("queued");
        expect(cancelResult).toBe(true);
        const cancelled = yield* Fiber.await(queued);

        expect(Exit.isFailure(cancelled)).toBe(true);
        const size = yield* Queue.size(held.answered);
        expect(size).toBe(0);
        yield* Deferred.succeed(held.release, undefined);
        const firstResult = yield* Fiber.join(first);
        expect(JSON.parse(firstResult)).toMatchObject({
          ok: true,
        });
        const secondResult = yield* Fiber.join(second);
        expect(JSON.parse(secondResult)).toMatchObject({
          ok: true,
        });
        const sizeAfterRelease = yield* Queue.size(held.answered);
        expect(sizeAfterRelease).toBe(0);
        const namesResult = yield* names(folder);
        expect(namesResult).toEqual(["first.json", "second.json"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "cancels an export and a queued job, lets another query finish, and recovers the Worker",
    () =>
      Effect.gen(function* () {
        const folder = yield* exportFolder;
        const held = yield* holdSlots;
        const reading = {
          reading: yield* Deferred.make<void>(),
          release: yield* Deferred.make<void>(),
        };
        chunkHold = reading;
        yield* Effect.addFinalizer(() =>
          Deferred.succeed(reading.release, undefined).pipe(
            Effect.andThen(
              Effect.sync(() => {
                chunkHold = undefined;
              }),
            ),
          ),
        );
        const running = yield* started(
          large.service.query(
            cliInput({
              ...LARGE,
              id: "running",
              output: join(folder, "cancelled.json"),
            }),
          ),
        );
        const other = yield* started(
          large.service.query(
            cliInput({ ...LARGE, fields: "[]", limit: "100" }),
          ),
        );
        yield* Queue.take(held.answered);
        yield* Queue.take(held.answered);
        const waiting = yield* started(
          large.service.query(cliInput({ limit: "1", id: "waiting" })),
        );
        yield* Queue.takeBetween(held.requests, 3, 3);
        const cancelResult = yield* large.service.cancel("waiting");
        expect(cancelResult).toBe(true);
        const waitingResult = yield* Fiber.await(waiting);
        expect(Exit.isFailure(waitingResult)).toBe(true);
        const size = yield* Queue.size(held.answered);
        expect(size).toBe(0);
        yield* Deferred.succeed(held.release, undefined);
        yield* Deferred.await(reading.reading);

        const runningCancel = yield* large.service.cancel("running");
        expect(runningCancel).toBe(true);

        const runningResult = yield* Fiber.await(running);
        expect(Exit.isFailure(runningResult)).toBe(true);
        const otherResult = yield* Fiber.join(other);
        expect(JSON.parse(otherResult)).toMatchObject({
          ok: true,
        });
        const namesResult = yield* names(folder);
        expect(namesResult).toEqual([]);
        const queryResult = yield* large.service.query(
          cliInput({ limit: "1" }),
        );
        expect(JSON.parse(queryResult)).toMatchObject({
          ok: true,
          returnedCount: 1,
        });
      }).pipe(Effect.scoped),
  );
});

const planned = (text: string) => {
  const file = parseQueryFile(text);
  return new ViewPlanner({
    context: () => undefined,
    host: () => null,
    notes: { itemKeys: () => [], read: () => ({ note: false }) },
  }).plan(file, file.views[0]!).request;
};
const keysOf = (outcome: QueryViewOutcome) => {
  if (outcome.kind !== "result")
    throw new Error(
      outcome.kind === "failed" ? outcome.diagnostic.code : outcome.kind,
    );
  return (outcome.result.rows ?? []).map((row) => row.indexedKey);
};

describe("A Query Block over an online library of 9,237 papers", () => {
  const PAPERS = 9237;
  const PIXEL_7A_BUDGET = workerMemoryBudgetBytes(8 * 1024 ** 3);
  const BLOCK = "views:\n  - type: table\n    name: Papers\n    from: items\n";
  let library: QueryFixture;
  let whole: QueryFixture;
  let seeded: ScenarioApi;
  let sync: () => Promise<void>;

  beforeAll(async () => {
    seeded = stack.use(openScenarioApi());
    seedLibrary(seeded.api.user, { items: PAPERS });
    const connection = {
      api: seeded.api,
      key: seeded.key,
      fetch: fakeApiFetch(seeded.api),
    };
    const parts = stack.use(
      webApiReadsService(connection, {
        queryJobs: makeQueryJobRunner({ meter: {} }),
        budgetBytes: PIXEL_7A_BUDGET,
      }),
    );
    const complete = stack.use(
      webApiReadsService(connection, {
        queryJobs: makeQueryJobRunner({ meter: {} }),
      }),
    );
    library = await build(parts.reads);
    whole = await build(complete.reads);
    sync = async () => {
      await Effect.runPromise(parts.refresh);
      await Effect.runPromise(complete.refresh);
    };
  });

  it("reads every paper of the block in parts that each fit the Worker's allowance, in the order of a read with no allowance", async () => {
    const request = planned(BLOCK);
    const keys: string[] = [];
    let parts = 0;
    while (parts < 10) {
      const part = await run(library, { ...request, rowsFrom: keys.length });
      expect(
        new TextEncoder().encode(JSON.stringify(part)).byteLength,
      ).toBeLessThanOrEqual(onlineReadLimits.completeViewBytes);
      keys.push(...keysOf(part));
      parts++;
      if (part.kind !== "result" || !part.result.overflowed) break;
    }
    expect(parts).toBeGreaterThan(1);
    expect(keys).toEqual(keysOf(await run(whole, request)));
  }, 30_000);

  it("shows the first rows of a block with no limit and the count of every paper, in a reply within the Worker's allowance", async () => {
    const request = planned(BLOCK);
    const everything = await run(library, {
      from: "items",
      fields: [],
      limit: 1,
    });
    if (everything.kind !== "result") throw new Error(everything.kind);
    const papers = everything.result.matchedCount;
    expect(papers).toBeGreaterThanOrEqual(PAPERS);

    const outcome = await run(library, request);
    expect(
      outcome.kind === "failed" ? outcome.diagnostic.code : outcome.kind,
    ).toBe("result");
    if (outcome.kind !== "result") return;
    const rows = outcome.result.rows ?? [];
    const replyBytes = new TextEncoder().encode(
      JSON.stringify(outcome),
    ).byteLength;
    expect(outcome.result).toMatchObject({
      matchedCount: papers,
      returnedCount: rows.length,
      truncated: true,
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(papers);
    expect(replyBytes).toBeLessThanOrEqual(onlineReadLimits.completeViewBytes);

    const page = await run(library, { ...request, limit: rows.length });
    if (page.kind !== "result") throw new Error(page.kind);
    expect(rows.map((row) => row.indexedKey)).toEqual(
      (page.result.rows ?? []).map((row) => row.indexedKey),
    );
  });

  const BY_TITLE = `${BLOCK}    sort:\n      - property: title\n        direction: ASC\n`;
  const stateOf = (outcome: QueryViewOutcome) => {
    if (outcome.kind !== "result") throw new Error(outcome.kind);
    return outcome.result.libraryState;
  };

  it("answers a new state of the library after a sync that renames a paper and keeps the count", async () => {
    const request = planned(BY_TITLE);
    const before = stateOf(await run(library, request));
    expect(before?.from).toEqual(expect.any(String));
    expect(before?.to).toBe(before?.from);
    expect(stateOf(await run(library, request))).toEqual(before);

    const [first] = keysOf(await run(library, request));
    seeded.api.user.updateItem(first!, { title: "zzzz renamed in Zotero" });
    await sync();

    expect(stateOf(await run(library, request))?.from).not.toBe(before?.from);
  }, 60_000);

  const exportWithSyncBefore = async (part: number, change: () => void) => {
    const request = planned(BY_TITLE);
    let reads = 0;
    const service = Object.create(library.service) as typeof library.service;
    service.run = (sent: QueryViewRequest) =>
      reads++ === part
        ? Effect.promise(async () => {
            change();
            await sync();
          }).pipe(Effect.andThen(library.service.run(sent)))
        : library.service.run(sent);
    const every = await Effect.runPromise(
      readEveryRow(request, null).pipe(
        Effect.provideService(QueryService, service),
      ),
    );
    return {
      keys: every.map((row) => row.indexedKey),
      after: keysOf(await run(whole, request)),
      reads,
    };
  };

  it("exports every paper of the library after a sync that moves a paper of the first part to the end between two parts", async () => {
    const firstPart = keysOf(await run(library, planned(BY_TITLE)));
    const moved = firstPart[10]!;
    const { keys, after, reads } = await exportWithSyncBefore(1, () =>
      seeded.api.user.updateItem(moved, { title: "zzzzz moved to the end" }),
    );

    expect(after.indexOf(moved)).toBeGreaterThanOrEqual(firstPart.length);
    expect(keys).toEqual(after);
    expect(reads).toBeGreaterThan(2);
  }, 120_000);

  it("exports every paper of the library after a sync that deletes one paper and adds another between two parts", async () => {
    const gone = keysOf(await run(whole, planned(BY_TITLE)))[20]!;
    const { keys, after } = await exportWithSyncBefore(1, () => {
      seeded.api.user.deleteItem(gone);
      seeded.api.user.putItem({
        key: seedItemKey(PAPERS + 1),
        itemType: "journalArticle",
        title: "zzzzz added in Zotero",
        creators: [],
        tags: [],
        collections: [],
        relations: {},
        dateAdded: "2026-01-01T10:00:00Z",
        dateModified: "2026-01-09T10:00:00Z",
      });
    });

    expect(after).not.toContain(gone);
    expect(after).toContain(seedItemKey(PAPERS + 1));
    expect(keys).toEqual(after);
  }, 120_000);

  describe("while its search index builds", () => {
    let building: QueryFixture;
    const permits = Effect.runSync(Queue.unbounded<void>());
    const taken = Effect.runSync(Queue.unbounded<void>());
    const asked = Deferred.makeUnsafe<void>();
    const letIndexWrite = Effect.andThen(
      Queue.offerAll(permits, [undefined, undefined]),
      Queue.takeN(taken, 2),
    );

    beforeAll(async () => {
      const { reads } = stack.use(
        webApiReadsService(
          {
            api: seeded.api,
            key: seeded.key,
            fetch: fakeApiFetch(seeded.api),
          },
          {
            queryJobs: makeQueryJobRunner({ meter: {} }),
            budgetBytes: PIXEL_7A_BUDGET,
          },
          {
            slicing: { sliceMillis: Number.MAX_SAFE_INTEGER },
            betweenSlices: Deferred.succeed(asked, undefined).pipe(
              Effect.andThen(Queue.take(permits)),
              Effect.andThen(Queue.offer(taken, undefined)),
              Effect.asVoid,
            ),
          },
        ),
      );
      building = await build(reads);
      await Effect.runPromise(Deferred.await(asked));
    }, 120_000);

    it.effect(
      "exports every paper of the block in parts with index steps between them, in one read of each part",
      () =>
        Effect.gen(function* () {
          const request = planned(BY_TITLE);
          const expected: string[] = [];
          for (;;) {
            const part = yield* Effect.promise(() =>
              run(building, { ...request, rowsFrom: expected.length }),
            );
            expected.push(...keysOf(part));
            if (part.kind !== "result" || !part.result.overflowed) break;
          }
          const sent: number[] = [];
          const service = Object.create(
            building.service,
          ) as typeof building.service;
          service.run = (part: QueryViewRequest) =>
            Effect.gen(function* () {
              if (sent.length > 0) yield* letIndexWrite;
              sent.push(part.rowsFrom ?? 0);
              return yield* building.service.run(part);
            });
          const every = yield* readEveryRow(request, null).pipe(
            Effect.provideService(QueryService, service),
          );

          expect(sent.length).toBeGreaterThan(1);
          expect(sent.filter((from) => from === 0)).toHaveLength(1);
          expect(every.map((row) => row.indexedKey)).toEqual(expected);
        }),
      120_000,
    );

    it.effect(
      "answers a new state for a search after an index step, and the same state with none",
      () =>
        Effect.gen(function* () {
          const request = planned(`${BLOCK}    search: reading habits\n`);
          const read = Effect.map(
            Effect.promise(() => run(building, request)),
            (outcome) => stateOf(outcome),
          );
          const before = yield* read;
          expect(before?.to).toBe(before?.from);
          const again = yield* read;
          expect(again).toEqual(before);

          yield* letIndexWrite;

          const after = yield* read;
          expect(after?.to).toBe(after?.from);
          expect(after?.from).not.toBe(before?.from);
        }),
      60_000,
    );
  });
});

describe("A Query Block whose first paper alone is larger than the Worker's allowance", () => {
  let library: QueryFixture;

  beforeAll(async () => {
    const seeded = stack.use(openScenarioApi());
    const paper = (at: number, title: string) => ({
      key: seedItemKey(at),
      itemType: "journalArticle",
      title,
      creators: [],
      tags: [],
      collections: [],
      relations: {},
      dateAdded: "2026-01-01T10:00:00Z",
      dateModified: "2026-01-09T10:00:00Z",
    });
    seeded.api.user.putItem(paper(0, "x".repeat(2_200_000)));
    seeded.api.user.putItem(paper(1, "A short title"));
    const { reads } = stack.use(
      webApiReadsService(
        {
          api: seeded.api,
          key: seeded.key,
          fetch: fakeApiFetch(seeded.api),
        },
        {
          queryJobs: makeQueryJobRunner({ meter: {} }),
          budgetBytes: workerMemoryBudgetBytes(8 * 1024 ** 3),
        },
      ),
    );
    library = await build(reads);
  });

  it("names the record that is too large, and shows no empty list of first rows", async () => {
    const outcome = await run(
      library,
      planned("views:\n  - type: table\n    name: Papers\n    from: items\n"),
    );

    expect(outcome.kind).toBe("failed");
    if (outcome.kind !== "failed") throw new Error(outcome.kind);
    expect(serializeReply(outcome.diagnostic)).toMatchObject({
      code: "online-record-too-large",
      message: "One row of the result exceeds the available memory.",
    });
  });
});
