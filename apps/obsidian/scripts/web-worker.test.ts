import { beforeAll, describe, expect, it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { normalizePath, parseSync } from "vite";

import { regex } from "@zotlit/config/regex";
import fullContract from "@zotlit/db/contract/ir.json" with { type: "json" };
import runtimeContract from "@zotlit/db/contract/ir.runtime.json" with { type: "json" };
import { floorScope } from "@zotlit/plugin-kernel/__fixtures__/floor-scope.ts";
import {
  floorApis,
  missingFloorApis,
} from "@zotlit/plugin-kernel/worker/fills.ts";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import { workerQuery } from "@zotlit/query-views/__fixtures__/item-query/worker-query.ts";
import { visibleText } from "@zotlit/query-views/core/item-query/visible-text.ts";
import {
  QUERY_COMMAND,
  QUERY_SCHEMA_COMMAND,
} from "@zotlit/query-views/worker/item-query/contract.ts";
import type { QueryViewRequest } from "@zotlit/query-views/worker/item-query/query-view.ts";
import type {
  QueryJob,
  QueryTypedJob,
} from "@zotlit/query-views/worker/item-query/worker-protocol.ts";
import { getFixtureLayout } from "@zotlit/scripts/fixture";
import {
  loadMobileFixture,
  MOBILE_FIXTURE_ACCOUNT,
  MOBILE_FIXTURE_KEY,
} from "@zotlit/scripts/fixture/mobile";
import { LIBRARIES, SEEDED_CITATION_KEYS } from "@zotlit/scripts/fixture/spec";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import { checkLoads } from "@zotlit/scripts/shell/worker-loads";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";
import { fakeRequestUrl } from "@zotlit/web-library/fake-zotero-api";
import { openScenarioApi } from "@zotlit/web-library/fake-zotero-api/scenario";
import {
  requestLibraryChange,
  startFakeZoteroServer,
} from "@zotlit/web-library/fake-zotero-api/server";
import { startWebWorker } from "@zotlit/zotero-reads/client/web-worker.ts";
import {
  DEFAULT_LIBRARY_SCOPE,
  MY_LIBRARY_SCOPE,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { QueryAnswerPart } from "@zotlit/zotero-reads/contract/rpc.ts";

import {
  builtModule,
  builtRoot,
  exported,
  floorConfig,
  floorOf,
  floorWasm,
  floorWorker,
  ROOTS,
} from "./__fixtures__/floor-worker.ts";
import { pluginBuildBase } from "./build-base.ts";
import { fullContractIRPath } from "./contract-ir.ts";
import { desktopReadsRoot } from "./desktop-worker.ts";

const inflated = (base64: string) =>
  new Blob([inflateRawSync(Buffer.from(base64, "base64"))]);

const built = Promise.all(
  ROOTS.map(async (root) => inflated(exported(await builtModule(root)))),
).then(([source, floor]) => ({ source: source!, floor: floor! }));

const plainTexts = Promise.all(
  ROOTS.map(async (root) =>
    exported(await builtModule({ ...root, form: "string" })),
  ),
).then(([source, floor]) => ({ source: source!, floor: floor! }));

const sha256Of = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

const FLOOR_JOB = {
  vault: { name: "Floor", path: "/vaults/floor" },
  scope: MY_LIBRARY_SCOPE,
  attachmentPaths: { dataDir: "/zotero", baseAttachmentPath: null },
} as const;

function floorQuery(id: string, params: Record<string, string>): QueryJob {
  const query = workerQuery(params);
  return {
    schema: false,
    dataset: query.from,
    command: QUERY_COMMAND,
    query,
    id,
    ...FLOOR_JOB,
  };
}

const floorView = (id: string, view: QueryViewRequest): QueryTypedJob => ({
  command: QUERY_COMMAND,
  schema: false,
  view,
  id,
  ...FLOOR_JOB,
});

const envelopeOf = (parts: Iterable<QueryAnswerPart>) =>
  JSON.parse(
    new TextDecoder().decode(
      Buffer.concat(
        [...parts].flatMap((part) =>
          part._tag === "Chunk" ? [part.bytes] : [],
        ),
      ),
    ),
  ) as {
    ok: boolean;
    returnedCount?: number;
    groups?: {
      value: unknown;
      count: number;
      rows: { indexedKey: string; values: Record<string, unknown> }[];
    }[];
    rows?: { indexedKey: string; values: Record<string, unknown> }[];
  };

const FOUR_VITE_BUILDS_UNDER_LOAD_MS = 60_000;

const { define, resolve } = pluginBuildBase(
  "production",
  RUNTIMES.desktopRenderer,
);

it.each([desktopReadsRoot("production", { define, resolve }), ROOTS[0]!])(
  "limits template contract reads in $id to the tested snapshot readers",
  async (root) => {
    const contractId = normalizePath(fullContractIRPath);
    const readers = new Set<string>();
    let workerContract: unknown;
    await builtModule({
      ...root,
      config: {
        ...root.config,
        plugins: [
          ...(root.config.plugins ?? []),
          {
            name: "test-contract-readers",
            enforce: "pre",
            transform(source, id) {
              if (id === contractId) workerContract = JSON.parse(source);
            },
            generateBundle(_, bundle) {
              const imports = this.getModuleInfo(contractId)?.importers ?? [];
              for (const chunk of Object.values(bundle)) {
                if (chunk.type === "chunk")
                  for (const id of imports)
                    if (chunk.moduleIds.includes(id))
                      readers.add(id.split("/packages/").at(-1)!);
              }
            },
          },
        ],
      },
    });
    expect(workerContract).toEqual({
      ...runtimeContract,
      itemTypes: fullContract.itemTypes,
    });
    expect(readers).toEqual(
      new Set([
        "db/src/template-data/serialize.ts",
        "zotero-reads/src/worker/snapshot/allowlist.ts",
      ]),
    );
  },
  60_000,
);

describe("the Web Worker root of main.js", () => {
  beforeAll(
    () => Promise.all([built, plainTexts]),
    FOUR_VITE_BUILDS_UNDER_LOAD_MS,
  );

  it("fills every API of ZOTLIT_FLOOR from the floor piece", async () => {
    const { floor } = await plainTexts;
    const { scope, run } = floorScope(ZOTLIT_FLOOR);
    expect(missingFloorApis(scope, ZOTLIT_FLOOR)).toEqual(
      floorApis(ZOTLIT_FLOOR),
    );
    run(floor);
    expect(missingFloorApis(scope, ZOTLIT_FLOOR)).toEqual([]);
  });

  it("holds the built roots to one importScripts call of the piece URL and no require", async () => {
    const { source, floor } = await plainTexts;
    const [root, piece] = ROOTS;
    const loads = (code: string) =>
      checkLoads(parseSync("worker.js", code).program, {
        runtime: root!.runtime,
        ...root!.fill,
      });
    expect(loads(source)).toEqual([]);
    expect(checkLoads(parseSync("piece.js", floor).program, piece!)).toEqual(
      [],
    );
    const call = regex(
      "(?<scope>[\\w$]+)\\.importScripts\\(\\k<scope>\\.zotlitFloorPiece\\)",
    );
    expect(source).toMatch(call);
    const SCRIPTS = stringContaining(
      "worker.js calls importScripts with another URL",
    );
    expect(
      loads(
        source.replace(
          call,
          '$<scope>.importScripts($<scope>.zotlitFloorPiece, "extra.js")',
        ),
      ),
    ).toEqual([SCRIPTS]);
    expect(
      loads(
        source.replace(call, "$<scope>.importScripts(config.zotlitFloorPiece)"),
      ),
    ).toEqual([SCRIPTS]);
    expect(loads(`${source};require("node:fs");`)).toEqual([
      expect.stringContaining('worker.js requires "node:fs"'),
    ]);
  });

  it.effect(
    "syncs a library and answers each kind of read with the globals, statics, prototype methods and iterator helpers that Chrome 133 or Safari 18.6 lack removed",
    () =>
      Effect.gen(function* () {
        const code = yield* Effect.promise(() => built);
        const floor = floorOf();
        const wasm = yield* Effect.promise(() => floorWasm());
        const scenario = yield* Effect.acquireDisposable(
          Effect.sync(() => openScenarioApi()),
        );
        scenario.api.user.updateItem("ART2FULL", {
          title: "长江流域的城市化研究",
        });
        const answers = yield* Effect.scoped(
          Effect.gen(function* () {
            const reads = yield* startWebWorker(
              { code, wasm: wasm.slice(), tokenizerVersion: 1 },
              {
                config: floorConfig(scenario.key, "https://api.zotero.test"),
                storage: "memory",
                spawn: (url) => floorWorker(url, floor, scenario.api),
                send: fakeRequestUrl(scenario.api),
              },
            );
            yield* reads.Refresh();
            const searchIndex = yield* reads.SearchIndexStatus();
            const chinese = yield* reads.SearchItems({
              libraryIDs: [1],
              query: "流域",
              limit: 5,
            });
            const status = yield* reads.SyncStatus();
            const libraries = yield* reads.Libraries({});
            const itemIDs = (yield* reads.ScopeItemIDs({
              kind: "literature-items",
              libraryID: 1,
            }))!;
            const refs = yield* Stream.runCollect(
              reads.ChildNoteRefs({ itemIDs }),
            );
            const paths = (yield* Stream.runCollect(
              reads.AttachmentPathIndex({}),
            )).flat();
            const sources = yield* reads.AttachmentSources({
              attachmentKeys: paths.map((attachment) => attachment.indexedKey),
            });
            const citations = yield* reads.CitationLookup({
              scope: null,
              citekeys: ["lovelace2020"],
              annotationKeys: sources.annotations.map((a) => a.indexedKey),
            });
            const hits = yield* reads.SearchItems({
              libraryIDs: [1],
              query: "a",
              limit: 5,
            });
            const snapshot = yield* reads.ItemSnapshot({
              selection: { library: { type: "personal" }, key: "ART2FULL" },
              provenance: { kind: "sample", id: "floor" },
            });
            const tags = yield* reads.TagNames({});
            const collections = yield* reads.CollectionPaths({
              libraryIDs: [1],
            });
            const itemQuery = yield* Stream.runCollect(
              reads.QueryAnswer({
                job: floorQuery("floor-items", {
                  filter:
                    'date.year >= 1000 && tags.map(value.lower()).length >= 0 && title.lower().contains("")',
                  formulas: '{"year":"date.year","next":"formula.year + 1"}',
                  fields: "title,formula.next",
                  sort: "-date,title",
                  group: "itemType",
                  limit: "all",
                }),
              }),
            );
            const suggesterView = yield* reads.ItemQuery({
              job: floorView("floor-suggester", {
                from: "annotations",
                filter: `${visibleText("text")}.lower().contains("a") || ${visibleText("comment")}.lower().contains("a")`,
                fields: ["type", "text", "comment", "color", "item.title"],
                sort: [{ field: "dateAdded", direction: "desc" }],
                limit: 50,
              }),
            });
            const collectionCounts = yield* reads.ItemQuery({
              job: floorView("floor-collections", {
                from: "items",
                fields: [],
                group: "collections[]",
                limit: null,
                libraries: {
                  mode: "selected",
                  libraries: [{ type: "personal" }],
                },
              }),
            });
            const customFields = yield* reads.ItemQuery({
              job: {
                command: QUERY_SCHEMA_COMMAND,
                schema: false,
                customFields: true,
                id: "floor-custom-fields",
                ...FLOOR_JOB,
              },
            });
            const attachmentQuery = yield* Stream.runCollect(
              reads.QueryAnswer({
                job: floorQuery("floor-attachments", {
                  from: "attachments",
                  fields: "title,path,exists",
                  limit: "all",
                }),
              }),
            );
            yield* reads.Configure(
              floorConfig(
                "revokedfloorkey000000000",
                "https://api.zotero.test",
              ),
            );
            const failed = yield* Effect.exit(reads.Refresh());
            const failedStatus = yield* reads.SyncStatus();
            return {
              collections,
              failed,
              failedStatus,
              itemQuery,
              attachmentQuery,
              suggesterView,
              collectionCounts,
              customFields,
              searchIndex,
              chinese,
              status,
              libraries,
              refs: refs.flat(),
              paths,
              sources,
              citations,
              hits,
              snapshot,
              tags,
            };
          }),
        );
        expect(Atomics.load(floor.requested, 0)).toBe(1);
        expect(answers.status).toMatchObject({ state: "ready", problem: null });
        expect(answers.libraries.length).toBeGreaterThan(1);
        expect(answers.refs.length).toBeGreaterThan(0);
        expect(answers.paths.length).toBeGreaterThan(0);
        expect(answers.sources.attachments.length).toBeGreaterThan(0);
        expect(answers.citations.citekeys.get("lovelace2020")).toMatchObject({
          kind: "unique",
        });
        expect(answers.hits.length).toBeGreaterThan(0);
        expect(answers.snapshot.revision).toMatch(/^[0-9a-f]{64}$/);
        expect(answers.tags.length).toBeGreaterThan(0);
        expect(answers.collections.length).toBeGreaterThan(0);
        expect(answers.failed._tag).toBe("Failure");
        expect(answers.failedStatus).toMatchObject({
          state: "ready",
          problem: { _tag: "key-invalid" },
        });
        const items = envelopeOf(answers.itemQuery);
        expect(items).toMatchObject({ ok: true, returnedCount: 7 });
        expect(
          items.groups?.map(({ value, count }) => ({ value, count })),
        ).toEqual([
          { value: "book", count: 1 },
          { value: "bookSection", count: 2 },
          { value: "journalArticle", count: 4 },
        ]);
        expect(items.groups?.[0]?.rows).toEqual([
          {
            indexedKey: "BK2MNTH2",
            values: { title: "Methods for Everyone", "formula.next": 2020 },
          },
        ]);
        expect(
          answers.suggesterView.view?.kind === "result" &&
            answers.suggesterView.view.result.rows?.map(
              (row) => row.indexedKey,
            ),
        ).toEqual(["ANN2LINK", "ANN2UNDR", "ANN2HGHT"]);
        expect(
          answers.collectionCounts.view?.kind === "result" &&
            answers.collectionCounts.view.result.groups?.map(
              ({ value, count }) => [value, count],
            ),
        ).toEqual([
          ["Teaching/Methods", 1],
          ["Thesis", 1],
          ["Thesis/Methods", 2],
          [null, 7],
        ]);
        expect(answers.customFields).toMatchObject({
          command: QUERY_SCHEMA_COMMAND,
          customFields: [],
        });
        const attachments = envelopeOf(answers.attachmentQuery);
        expect(attachments.ok).toBe(true);
        expect(attachments.rows?.length).toBeGreaterThan(0);
        expect(attachments.rows?.map((row) => row.values.exists)).toEqual(
          attachments.rows?.map(() => false),
        );
        expect(answers.searchIndex).toEqual({ _tag: "Ready", updating: false });
        expect(answers.chinese.map((hit) => hit.item.key)).toContain(
          "ART2FULL",
        );
      }),
    60_000,
  );

  it.effect(
    "syncs the built Fixture, resolves its seeded citation keys and annotations, and reads a change in one more sync",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const workspaceRoot = yield* Effect.promise(() =>
            getWorkspaceRoot(import.meta.dirname),
          );
          const scratch = join(workspaceRoot, ".scratch");
          yield* Effect.promise(() => mkdir(scratch, { recursive: true }));
          const root = yield* Effect.acquireRelease(
            Effect.promise(() =>
              mkdtemp(join(scratch, "mobile-worker-fixture-")),
            ),
            (path) =>
              Effect.promise(() => rm(path, { recursive: true, force: true })),
          );
          const api = yield* Effect.promise(() =>
            loadMobileFixture(getFixtureLayout(root)),
          );
          const server = yield* Effect.acquireRelease(
            Effect.promise(() => startFakeZoteroServer(api)),
            (server) => Effect.promise(() => server.close()),
          );
          const code = yield* Effect.promise(() => built);
          const wasm = yield* Effect.promise(() => floorWasm());
          const reads = yield* startWebWorker(
            { code, wasm, tokenizerVersion: 1 },
            {
              config: {
                ...floorConfig(MOBILE_FIXTURE_KEY, server.url),
                consentedUserID: MOBILE_FIXTURE_ACCOUNT.userID,
              },
              storage: "memory",
              spawn: (url) => floorWorker(url, floorOf(), { handle: fetch }),
              send: fakeRequestUrl({ handle: fetch }),
            },
          );
          yield* reads.Refresh();
          const syncStatus = yield* reads.SyncStatus();
          expect(syncStatus).toMatchObject({
            state: "ready",
            problem: null,
          });
          const libraries = yield* reads.Libraries({});
          expect(libraries.map(({ groupID }) => groupID)).toEqual(
            expect.arrayContaining(LIBRARIES.map(({ groupID }) => groupID)),
          );
          expect(libraries).toHaveLength(LIBRARIES.length);
          const citations = yield* reads.CitationLookup({
            scope: DEFAULT_LIBRARY_SCOPE,
            citekeys: Object.keys(SEEDED_CITATION_KEYS),
            annotationKeys: ["PUPR5FG5"],
          });
          expect(
            Object.fromEntries(
              [...citations.citekeys].map(([key, resolution]) => [
                key,
                resolution.kind,
              ]),
            ),
          ).toEqual(SEEDED_CITATION_KEYS);
          expect(citations.annotationKeys.get("PUPR5FG5")).toEqual({
            indexedKey: "RUGIER24",
            citekey: "rougierTenSimpleRules2014",
          });
          const shared = libraries.find(({ groupID }) => groupID === 4200309)!;
          const hits = yield* reads.SearchItems({
            libraryIDs: [shared.libraryID],
            query: "流域",
            limit: 5,
          });
          expect(hits.map(({ item }) => item.key)).toContain("CHNSEG5A");
          const query = {
            libraryIDs: libraries.map(({ libraryID }) => libraryID),
            query: "Mobile Fixture incremental research book",
            limit: 5,
          };
          expect(
            (yield* reads.SearchItems(query)).map(({ item }) => item.key),
          ).not.toContain("NEWBK222");
          yield* Effect.promise(() =>
            requestLibraryChange(server.url, {
              library: { type: "user", id: MOBILE_FIXTURE_ACCOUNT.userID },
              operation: "add-item",
              key: "NEWBK222",
              fields: { itemType: "book", title: query.query },
            }),
          );
          yield* reads.Refresh();
          const afterRefresh = yield* reads.SyncStatus();
          expect(afterRefresh).toMatchObject({
            state: "ready",
            problem: null,
          });
          expect(
            (yield* reads.SearchItems(query)).map(({ item }) => item.key),
          ).toContain("NEWBK222");
        }),
      ),
    60_000,
  );

  it.effect(
    "answers searches of the full-text index with no growth of the SQLite engine's memory",
    () =>
      Effect.gen(function* () {
        const code = yield* Effect.promise(() => built);
        const floor = floorOf();
        const wasm = yield* Effect.promise(() => floorWasm());
        const scenario = yield* Effect.acquireDisposable(
          Effect.sync(() => openScenarioApi()),
        );
        const words =
          "ritual memory labour archive frontier empire coastal river migration ledger theory market protest garden plague harbour letters ballad colonial urban".split(
            " ",
          );
        const titles = Array.from({ length: 2_000 }, (_, index) =>
          [3, 7, 11]
            .map((step) => words[(index * step) % words.length])
            .join(" "),
        );
        titles.forEach((title, index) =>
          scenario.api.user.putItem({
            key: `SRCH${String(index).padStart(4, "0").replaceAll("0", "Z").replaceAll("1", "Y")}`,
            itemType: "journalArticle",
            title,
            creators: [],
          }),
        );
        const bytes = yield* Effect.scoped(
          Effect.gen(function* () {
            const reads = yield* startWebWorker(
              { code, wasm, tokenizerVersion: 1 },
              {
                config: floorConfig(scenario.key, "https://api.zotero.test"),
                storage: "memory",
                spawn: (url) => floorWorker(url, floor, scenario.api),
                send: fakeRequestUrl(scenario.api),
              },
            );
            yield* reads.Refresh();
            const found = yield* reads.SearchItems({
              libraryIDs: [1],
              query: "ritual",
              limit: 50,
            });
            const synced = Atomics.load(floor.wasmBytes, 0);
            for (const title of titles.slice(0, 200))
              for (const query of [title.slice(0, 2), title.slice(0, 9), title])
                yield* reads.SearchItems({ libraryIDs: [1], query, limit: 50 });
            return {
              found: found.length,
              synced,
              searched: Atomics.load(floor.wasmBytes, 0),
            };
          }),
        );
        expect(bytes.found).toBe(50);
        expect(bytes.synced).toBeGreaterThan(0);
        expect(bytes.searched).toBe(bytes.synced);
      }),
    60_000,
  );

  it.effect(
    "reports an opfs-sahpool storage that cannot install as a failed read",
    () =>
      Effect.gen(function* () {
        const code = yield* Effect.promise(() => built);
        const wasm = yield* Effect.promise(() => floorWasm());
        const error = yield* Effect.scoped(
          startWebWorker(
            { code, wasm, tokenizerVersion: 1 },
            {
              config: floorConfig(
                "unusedkey000000000000000",
                "http://127.0.0.1:9",
              ),
              spawn: (url) => floorWorker(url, floorOf()),
              send: fakeRequestUrl({ handle: fetch }),
            },
          ).pipe(Effect.flatMap((client) => Effect.flip(client.Libraries({})))),
        );
        expect(error).toMatchObject({
          _tag: "DbUnavailable",
          message: "Missing required OPFS APIs.",
        });
      }),
    30_000,
  );

  it.effect(
    "on a host with every floor API, holds no polyfill code and requests no floor piece",
    () =>
      Effect.gen(function* () {
        const code = yield* Effect.promise(() => built);
        const [worker, piece] = yield* Effect.forEach(
          ROOTS,
          (root) => Effect.promise(() => builtRoot(root)),
          { concurrency: "unbounded" },
        );
        for (const name of [
          "temporal-polyfill",
          "core-js",
          "urlpattern-polyfill",
        ]) {
          const polyfill = (id: string) => id.includes(`/${name}/`);
          expect(piece!.moduleIds.some(polyfill)).toBe(true);
          expect(worker!.moduleIds.filter(polyfill)).toEqual([]);
        }
        const floor = floorOf([]);
        const wasm = yield* Effect.promise(() => floorWasm());
        const error = yield* Effect.scoped(
          startWebWorker(
            { code, wasm, tokenizerVersion: 1 },
            {
              config: floorConfig(
                "unusedkey000000000000000",
                "http://127.0.0.1:9",
              ),
              spawn: (url) => floorWorker(url, floor),
              send: fakeRequestUrl({ handle: fetch }),
            },
          ).pipe(Effect.flatMap((client) => Effect.flip(client.Libraries({})))),
        );
        expect(error).toMatchObject({ _tag: "DbUnavailable" });
        expect(Atomics.load(floor.requested, 0)).toBe(0);
      }),
    30_000,
  );

  it("inflates the embedded texts of main.js to the bytes of the built roots", async () => {
    const code = await built;
    const texts = await plainTexts;
    expect(sha256Of(new Uint8Array(await code.source.arrayBuffer()))).toBe(
      sha256Of(texts.source),
    );
    expect(sha256Of(new Uint8Array(await code.floor.arrayBuffer()))).toBe(
      sha256Of(texts.floor),
    );
  });

  it.effect(
    "fails the first request and stops the Worker when the floor piece does not load",
    () =>
      Effect.gen(function* () {
        const code = yield* Effect.promise(() => built);
        const floor = floorOf();
        const wasm = yield* Effect.promise(() => floorWasm());
        const scenario = yield* Effect.acquireDisposable(
          Effect.sync(() => openScenarioApi()),
        );
        const outcome = yield* Effect.scoped(
          Effect.gen(function* () {
            const reads = yield* startWebWorker(
              {
                code: {
                  ...code,
                  floor: new Blob(['throw new Error("No floor piece");']),
                },
                wasm,
                tokenizerVersion: 1,
              },
              {
                config: floorConfig(scenario.key, "https://api.zotero.test"),
                spawn: (url) => floorWorker(url, floor, scenario.api),
                send: fakeRequestUrl(scenario.api),
              },
            );
            const exit = yield* Effect.exit(reads.Libraries({}));
            yield* Effect.promise(() => floor.exited.promise);
            return { exit };
          }),
        );
        expect(outcome.exit._tag).toBe("Failure");
        expect(
          String(outcome.exit._tag === "Failure" && outcome.exit.cause),
        ).toContain("WorkerReceiveError");
        expect(Atomics.load(floor.closed, 0)).toBe(1);
      }),
    30_000,
  );

  it("starts each text with the licences of the packages it bundles", async () => {
    const texts = await plainTexts;
    const [sourceNotice, floorNotice] = [texts.source, texts.floor].map(
      (text) => text.slice(0, text.indexOf("*/\n(() => {")),
    );
    expect(sourceNotice).toMatch(
      /^@sqlite\.org\/sqlite-wasm \S+ \(Apache-2\.0\)$/m,
    );
    expect(sourceNotice).toContain("Apache License");
    expect(sourceNotice).toContain(
      "LICENSE for the sqlite3 WebAssembly/JavaScript APIs",
    );
    expect(texts.source.slice(sourceNotice!.length)).not.toContain("@preserve");
    expect(sourceNotice).toMatch(/^drizzle-orm \S+ \(Apache-2\.0\)$/m);
    expect(sourceNotice).toMatch(/^effect \S+ \(MIT\)$/m);
    expect(floorNotice).toMatch(/^temporal-polyfill \S+ \(MIT\)$/m);
    expect(floorNotice).toMatch(/^core-js \S+ \(MIT\)$/m);
    expect(floorNotice).toMatch(/^urlpattern-polyfill \S+ \(MIT\)$/m);
    expect(floorNotice).toContain("Permission is hereby granted");
  });
});
