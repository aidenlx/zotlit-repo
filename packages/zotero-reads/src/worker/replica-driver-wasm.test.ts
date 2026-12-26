import type { SyntheticPaper } from "#__fixtures__/synthetic-library.ts";
import { it as effect } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import { readDatabaseLayout } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import type { LocalSearchFollow, LocalSearchSource } from "@zotlit/db/search";
import {
  createReplicaSearchTables,
  followLocalSearchIndex,
  localSearchPragmas,
  searchSizes,
  writeLocalSearchStep,
} from "@zotlit/db/search";
import type { ItemQueryRequest, QueryDataset } from "@zotlit/item-query";
import {
  ANNOTATIONS,
  collectQuery,
  consumeQuery,
  ItemQuerySearch,
  ITEMS,
  NO_PDF_TEXT,
  noCitations,
} from "@zotlit/item-query";
import { sqliteEngine } from "@zotlit/search-tokenizer/libraries.ts";
import type { SqliteWasm } from "@zotlit/sqlite/wasm";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";

import { Connection } from "./connection.ts";
import { ItemSearch, layerFullTextItemSearch } from "./item-search.ts";
import { wasmReplicaDriver } from "./replica-driver-wasm.ts";
import {
  INDEX_BUDGET_MIB,
  REPLICA_CACHE_BYTES,
  REPLICA_PAGE_SIZE,
  REPLICA_TEMP_CACHE_BYTES,
  SEARCH_BUDGET_MIB,
} from "./replica-driver.ts";
import { replicaStoreStamp } from "./replica-store.ts";
import { WEB_SEARCH } from "./serve-web.ts";

import { matchRuleSeed } from "#__fixtures__/match-rules.ts";
import { searchIndexCurrent } from "#__fixtures__/search-index.ts";
import {
  syntheticApi,
  syntheticLibrary,
} from "#__fixtures__/synthetic-library.ts";
import {
  keptEngine,
  loadSearchEngine,
  memoryWebApiSource,
  mobileWebApiSource,
} from "#__fixtures__/web-api.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";

const [REPLICA_FILE] = REPLICA_FILES;

const require = createRequire(import.meta.url);
const GLUE_WASM = readFileSync(
  require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
);
const ENGINE_WASM = readFileSync(sqliteEngine());

const named = (
  entries: readonly { module?: string; name: string; kind: string }[],
) =>
  entries
    .map(({ module, name, kind }) => `${module ?? ""} ${name} ${kind}`)
    .toSorted();

const interfaceOf = (bytes: Uint8Array<ArrayBuffer>) => {
  const module = new WebAssembly.Module(bytes);
  return {
    imports: named(WebAssembly.Module.imports(module)),
    exports: named(WebAssembly.Module.exports(module)),
  };
};

async function sourceOf(wasm: Uint8Array) {
  using engine = await loadSqliteWasm({ wasm, storage: "memory" });
  using database = engine.open({ file: "source.sqlite" });
  return database.db.get<{ version: string; source: string }>(
    "select sqlite_version() as version, sqlite_source_id() as source",
  );
}

describe("the SQLite Engine of the Resource Pack", () => {
  it("has the imports and exports of the binary that the glue of @sqlite.org/sqlite-wasm was built for", () => {
    expect(interfaceOf(ENGINE_WASM)).toEqual(interfaceOf(GLUE_WASM));
  });

  it("is built from the SQLite source of that binary", async () => {
    expect(await sourceOf(ENGINE_WASM)).toEqual(await sourceOf(GLUE_WASM));
  });
});

const MiB = 1024 * 1024;

describe("the SQLite Engine replica driver with an active index", () => {
  it("gives a new file pages of the replica size and the cache of the replica in bytes", async () => {
    using engine = await loadSqliteWasm({
      wasm: ENGINE_WASM,
      storage: "memory",
    });
    const driver = wasmReplicaDriver(
      { ...engine, close: () => undefined },
      { tokenizerVersion: 1 },
    );
    const handle = driver.open("tiers.sqlite");
    try {
      handle.db.run("create table notes (id integer primary key)");
      expect(handle.db.get("pragma temp_store")).toEqual({ temp_store: 1 });
      expect(handle.db.get("pragma page_size")).toEqual({
        page_size: REPLICA_PAGE_SIZE,
      });
      expect(handle.db.get("pragma main.cache_size")).toEqual({
        cache_size: -REPLICA_CACHE_BYTES / 1024,
      });
      expect(handle.db.get("pragma temp.cache_size")).toEqual({
        cache_size: -REPLICA_TEMP_CACHE_BYTES / 1024,
      });
    } finally {
      handle.close();
    }
  });
});

type EngineExports = Record<string, (...args: number[]) => number>;
let loaded: { exports: EngineExports; memory: WebAssembly.Memory } | undefined;
const instantiate = WebAssembly.instantiate.bind(WebAssembly);
WebAssembly.instantiate = (async (
  source: BufferSource,
  imports?: WebAssembly.Imports,
) => {
  const made = await instantiate(source, imports);
  loaded = {
    exports: made.instance.exports as EngineExports,
    memory: imports!.env!.memory as WebAssembly.Memory,
  };
  return made;
}) as typeof WebAssembly.instantiate;

const SQLITE_STATUS_MEMORY_USED = 0;

function heapPeak(engine: NonNullable<typeof loaded>): number {
  const pointer = engine.exports.sqlite3_malloc!(8);
  engine.exports.sqlite3_status!(
    SQLITE_STATUS_MEMORY_USED,
    pointer,
    pointer + 4,
    1,
  );
  const [, highwater] = new Int32Array(engine.memory.buffer, pointer, 2);
  engine.exports.sqlite3_free!(pointer);
  return highwater!;
}

const ACCOUNT = { userID: 42, username: "reader" } as const;
const WORKER_BUDGET = 32 * MiB;
const SEARCH_CAP = SEARCH_BUDGET_MIB * MiB;
const INDEX_BUDGET = INDEX_BUDGET_MIB * MiB;
const TEMP_STORE_FILE = 1;
const TEMP_STORE_MEMORY = 2;
const FILE_TEMP_CAP = searchSizes(INDEX_BUDGET_MIB).cacheKiB * 1024 + 2 * MiB;
const INDEXED_SYNC_CAP = 6.75 * MiB;
const PENDING_SYNC_CAP = 5.75 * MiB;
const OTHER_TOKENIZER_VERSION = 0;
const LONG_AUTHORS_CAP = 6 * MiB;

const capOf = (db: Pick<ZoteroDatabase, "get">, fileCap: number): number => {
  const tempStore = Number(
    db.get<{ temp_store: number }>("pragma temp_store")?.temp_store,
  );
  if (tempStore === TEMP_STORE_MEMORY) return INDEX_BUDGET;
  if (tempStore === TEMP_STORE_FILE) return fileCap;
  throw new Error(
    `The connection has temp_store ${tempStore}, which the gate has no cap for`,
  );
};
/** Of 638 searches in a library of 100,000 real papers, this one took the most memory. */
const LARGEST_SEARCH =
  "comp cont inte pres tran stud diff anal the of and in to a for with";
const UPDATED = 5_000;
const REPLICA_SETUP_LIMIT = 300_000;
const LARGE_LIBRARIES = ((value) => {
  if (value === undefined || value === "") return false;
  if (value === "required") return true;
  throw new Error(
    `ZOTLIT_TEST_LARGE_LIBRARIES is ${JSON.stringify(value)}: set it to "required" to run the 50,000 and 100,000-item cases, or leave it unset to skip them`,
  );
})(process.env.ZOTLIT_TEST_LARGE_LIBRARIES);

const synced = new Map<string, Uint8Array>();

const replicaOf = (papers: readonly SyntheticPaper[], annotated: boolean) =>
  Effect.gen(function* () {
    const kept = synced.get(`${papers.length} ${annotated}`);
    if (kept) return kept;
    for (const key of synced.keys())
      if (!key.startsWith(`${papers.length} `)) synced.delete(key);
    const searchEngine = yield* Effect.promise(() => loadSearchEngine());
    const engine = keptEngine(searchEngine);
    yield* Effect.scoped(
      Effect.flatMap(
        Layer.build(
          memoryWebApiSource(syntheticApi(papers, ACCOUNT, { annotated }), {
            engine: Effect.succeed(engine.engine),
          }),
        ),
        (context) => Context.get(context, Connection).refresh,
      ),
    );
    using database = engine.engine.open({ file: REPLICA_FILE });
    const bytes = database.export();
    synced.set(`${papers.length} ${annotated}`, bytes);
    return bytes;
  });

// The search tables of a replica with full text after a new Search
// Tokenizer: the open of the file finds another tokenizer version, so the
// sync builds the item index and the unit index of the whole library again in
// the same file. The mark is the stamp of a complete file with full text, as
// encodeMark of replica-store.ts writes it.
const giveOtherTokenizer = (engine: SqliteWasm) => {
  const driver = wasmReplicaDriver(engine, { tokenizerVersion: 1 });
  const handle = driver.open(REPLICA_FILE);
  try {
    handle.db.transaction((tx) =>
      createReplicaSearchTables(tx, OTHER_TOKENIZER_VERSION),
    );
    handle.exec(
      `pragma user_version = ${replicaStoreStamp(driver.fullText) * 2 + 1}`,
    );
  } finally {
    handle.close();
  }
};

// With no other tokenizer, the store opens no file, so its first sync downloads
// the library and builds the index in the same apply. A test replica from the
// source with no full text does not help there: its stamp is not the stamp of a
// replica with full text, so the store deletes it.
const replicaWithoutIndex = (
  papers: readonly SyntheticPaper[],
  fileCap: number,
  {
    annotated = false,
    otherTokenizer = false,
  }: { readonly annotated?: boolean; readonly otherTokenizer?: boolean } = {},
) =>
  Effect.gen(function* () {
    const seeded = syntheticApi(papers, ACCOUNT, { annotated });
    const searchEngine = yield* Effect.promise(() => loadSearchEngine());
    const fresh = keptEngine(searchEngine);
    const engine = loaded!;
    if (otherTokenizer) {
      const replica = yield* replicaOf(papers, annotated);
      {
        using database = fresh.engine.open({ file: REPLICA_FILE });
        database.import(replica);
      }
      giveOtherTokenizer(fresh.engine);
    }
    const context = yield* Layer.build(
      Layer.provideMerge(
        layerFullTextItemSearch(WEB_SEARCH),
        mobileWebApiSource(seeded, {
          engine: Effect.succeed(fresh.engine),
          budgetBytes: WORKER_BUDGET,
        }),
      ),
    );
    const revise = Effect.gen(function* () {
      const library = seeded.api.library({ type: "user", id: ACCOUNT.userID });
      const step = Math.floor(papers.length / UPDATED);
      for (let index = 0; index < UPDATED; index++)
        library.updateItem(papers[index * step]!.key, {
          title: `${papers[index * step]!.title} revision${index}`,
        });
      yield* Context.get(context, Connection).refresh;
    });
    const cap = yield* Effect.scoped(
      Effect.map(Context.get(context, Connection).borrow, (db) =>
        capOf(db, fileCap),
      ),
    );
    const withinBudget = () => {
      const peak = heapPeak(engine);
      expect(peak).toBeGreaterThan(MiB);
      expect(peak).toBeLessThanOrEqual(cap);
    };
    const revised = Effect.gen(function* () {
      const last = papers[(UPDATED - 1) * Math.floor(papers.length / UPDATED)]!;
      const found = yield* Context.get(context, ItemSearch).search({
        libraryIDs: [1],
        query: `revision${UPDATED - 1}`,
        limit: 5,
      });
      expect(found.map((hit) => hit.item.key)).toEqual([last.key]);
    });
    const search = Context.get(context, ItemSearch);
    const built = searchIndexCurrent(search);
    return {
      engine,
      connection: Context.get(context, Connection),
      search,
      built,
      revise,
      revised,
      withinBudget,
    };
  });

const queriesOf = (papers: readonly SyntheticPaper[]) =>
  papers
    .slice(0, 60)
    .flatMap((paper) => [
      paper.title.slice(0, 1),
      paper.title.slice(0, 2),
      paper.title.split(" ")[0]!,
      `${paper.creators[0]?.[1] ?? paper.title.slice(0, 3)} ${paper.year}`,
    ]);

const sizeCases = (count: number) => {
  let generated: readonly SyntheticPaper[] | undefined;
  const library = () => (generated ??= syntheticLibrary(count));

  beforeAll(
    () => Effect.runPromise(Effect.asVoid(replicaOf(library(), false))),
    REPLICA_SETUP_LIMIT,
  );

  effect.effect(
    `builds the index of a replica that has none, answers queries and applies a sync that changes ${UPDATED} indexed items across the library`,
    () =>
      Effect.gen(function* () {
        const papers = library();
        const {
          engine,
          connection,
          search,
          built,
          revise,
          revised,
          withinBudget,
        } = yield* replicaWithoutIndex(papers, INDEXED_SYNC_CAP, {
          annotated: true,
        });
        heapPeak(engine);
        yield* built;
        yield* connection.refresh;
        const kept = yield* Effect.scoped(
          Effect.map(connection.borrow, (db) =>
            db.all(
              "select sql from sqlite_stmt where sql like '%unitIndex%' and sql not like '%sqlite_stmt%' and sql not like '%''main''.''unitIndex_%'",
            ),
          ),
        );
        expect(kept).toEqual([]);
        const units = yield* Effect.scoped(
          Effect.map(connection.borrow, (db) =>
            db.get<{ n: number }>("select count(*) as n from unitIndexUnits"),
          ),
        );
        expect(units).toEqual({
          n: papers.length * 6 + Math.ceil(papers.length / 2),
        });
        const found = yield* search.search({
          libraryIDs: [1],
          query: papers[0]!.title.slice(0, 1),
          limit: 50,
        });
        expect(found.length).toBe(50);
        withinBudget();
        for (const query of queriesOf(papers))
          yield* search.search({ libraryIDs: [1], query, limit: 50 });
        withinBudget();
        const withSearch = <A, E>(
          run: Effect.Effect<A, E, ItemQueryDatabase>,
        ) =>
          Effect.scoped(
            Effect.flatMap(connection.borrow, (client) =>
              run.pipe(
                Effect.provideService(ItemQueryDatabase, {
                  client,
                  budgetBytes: WORKER_BUDGET,
                }),
                Effect.provideService(ItemQuerySearch, {
                  find: search.find,
                  findNext: search.findNext,
                  namedPapers: search.namedPapers,
                  newestPapers: search.newestPapers,
                  marks: search.marks,
                  citations: () => Effect.succeed(noCitations(NO_PDF_TEXT)),
                }),
              ),
            ),
          );
        const libraries = [{ libraryID: 1, groupID: null }];
        const itemQuery = (
          dataset: QueryDataset,
          request: Omit<ItemQueryRequest, "libraries">,
        ) => withSearch(collectQuery(dataset, { libraries, ...request }));
        const searched = {
          items: yield* itemQuery(ITEMS, {
            search: "drabe",
            fields: ["title", "matches"],
            limit: 50,
          }),
          annotations: yield* itemQuery(ANNOTATIONS, {
            search: "drabe",
            fields: ["matches"],
            limit: 50,
          }),
        };
        let allRows = 0;
        const allStates = yield* withSearch(
          consumeQuery(
            ITEMS,
            { libraries, search: "drabe", fields: ["matches"], limit: null },
            (summary) =>
              Effect.succeed({
                write: (chunk: readonly unknown[]) =>
                  Effect.sync(() => {
                    allRows += chunk.length;
                  }),
                end: Effect.succeed(
                  summary.search?.indexes.map(({ state }) => state._tag),
                ),
              }),
          ),
        );
        expect({
          items: searched.items.returnedCount,
          annotations: searched.annotations.returnedCount,
          all: allRows > 50,
          states: allStates,
        }).toEqual({
          items: 50,
          annotations: 50,
          all: true,
          states: ["Ready", "Ready"],
        });
        for (const query of queriesOf(papers))
          yield* itemQuery(ITEMS, { search: query, limit: 50 });
        withinBudget();
        const largest = yield* itemQuery(ITEMS, {
          search: LARGEST_SEARCH,
          searchKinds: ["item", "annotation", "abstract"],
          fields: ["title", "matches"],
          limit: 50,
        });
        expect(largest.returnedCount).toBeGreaterThan(0);
        expect(heapPeak(engine)).toBeLessThanOrEqual(SEARCH_CAP);
        const conditioned = {
          color: yield* itemQuery(ITEMS, {
            search: "drabe color:yellow",
            fields: ["title", "matches"],
            limit: 50,
          }),
          excluded: yield* itemQuery(ITEMS, {
            search: "drabe -color:yellow -tag:unread",
            fields: ["title", "matches"],
            limit: 50,
          }),
          tag: yield* itemQuery(ITEMS, {
            search: "drabe tag:unread",
            limit: 50,
          }),
        };
        expect({
          color: conditioned.color.returnedCount,
          excluded: conditioned.excluded.returnedCount > 0,
          tag: conditioned.tag.returnedCount,
        }).toEqual({ color: 50, excluded: true, tag: 0 });
        withinBudget();
        yield* revise;
        withinBudget();
        yield* revised;
        withinBudget();
      }),
    300_000,
  );

  effect.effect(
    "applies a sync that starts while the replica builds the index of the whole library again",
    () =>
      Effect.gen(function* () {
        const { engine, search, built, revise, revised, withinBudget } =
          yield* replicaWithoutIndex(library(), PENDING_SYNC_CAP, {
            otherTokenizer: true,
          });
        heapPeak(engine);
        const before = yield* search.status;
        expect(before._tag).toBe("Building");
        yield* revise;
        withinBudget();
        yield* built;
        yield* revised;
        withinBudget();
      }),
    300_000,
  );
};

const TITLE =
  "the full-text index of %i items on the SQLite Engine, at the memory budgets";

describe.each([10_000])(TITLE, sizeCases);

describe.skipIf(!LARGE_LIBRARIES).each([50_000, 100_000])(
  `${TITLE}${LARGE_LIBRARIES ? "" : " (skipped: set ZOTLIT_TEST_LARGE_LIBRARIES=required)"}`,
  sizeCases,
);

const AUTHORS_PER_PAPER = 1_000;

describe("the full-text index of papers with long author lists on the SQLite Engine, at the memory budgets", () => {
  effect.effect(
    `builds the index of a replica whose papers each have ${AUTHORS_PER_PAPER} authors and answers a query`,
    () =>
      Effect.gen(function* () {
        const papers = syntheticLibrary(400).map((paper, index) => ({
          ...paper,
          creators: Array.from(
            { length: AUTHORS_PER_PAPER },
            (_, author) =>
              [`Author${author}`, `Collaboration${index}x${author}`] as const,
          ),
        }));
        const { engine, connection, search, built } =
          yield* replicaWithoutIndex(papers, LONG_AUTHORS_CAP);
        const cap = yield* Effect.scoped(
          Effect.map(connection.borrow, (db) => capOf(db, LONG_AUTHORS_CAP)),
        );
        heapPeak(engine);
        yield* built;
        expect(heapPeak(engine)).toBeLessThanOrEqual(cap);
        const found = yield* search.search({
          libraryIDs: [1],
          query: "Collaboration399x999",
          limit: 5,
        });
        expect(found.map((hit) => hit.item.key)).toEqual([papers[399]!.key]);
      }),
    300_000,
  );
});

const LOCAL_SIZES = searchSizes(INDEX_BUDGET_MIB);
const LOCAL_PRAGMAS = localSearchPragmas(LOCAL_SIZES.cacheKiB);

function followLocal(
  index: ReturnType<SqliteWasm["open"]>,
  layout: LocalSearchSource["layout"],
): LocalSearchFollow {
  index.exec("attach database 'zotero.sqlite' as zotero");
  index.exec(LOCAL_PRAGMAS.clone("zotero"));
  const follow = followLocalSearchIndex(index.db, {
    tokenizerVersion: 1,
    directory: "zotero",
    file: "zotero",
    layout,
  });
  while (writeLocalSearchStep(index.db, follow, LOCAL_SIZES.batchRows) > 0);
  index.exec("detach database zotero");
  return follow;
}

const localCases = (count: number) => {
  it("builds, follows a save of 5,000 items and compares a restored backup", async () => {
    using sqlite = await loadSearchEngine();
    const engine = loaded!;
    let backup: Uint8Array;
    {
      using zotero = sqlite.open({ file: "zotero.sqlite" });
      createFixtureSchema(zotero);
      zotero.exec(
        "create unique index itemCreatorsOrder on itemCreators (itemID, orderIndex)",
      );
      zotero.exec(matchRuleSeed(syntheticLibrary(count)));
      backup = zotero.export();
    }
    using index = sqlite.open({ file: "search.sqlite" });
    index.exec(LOCAL_PRAGMAS.index);
    const cap = capOf(index.db, FILE_TEMP_CAP);
    const withinBudget = () => {
      const layout = (() => {
        using zotero = sqlite.open({ file: "zotero.sqlite" });
        return readDatabaseLayout(zotero.db);
      })();
      heapPeak(engine);
      const follow = followLocal(index, layout);
      const peak = heapPeak(engine);
      expect(peak).toBeGreaterThan(MiB);
      expect(peak).toBeLessThanOrEqual(cap);
      return follow;
    };
    expect(withinBudget()).toMatchObject({ _tag: "build", done: 0 });
    {
      using zotero = sqlite.open({ file: "zotero.sqlite" });
      zotero.exec(`
          update libraries set clientVersion = clientVersion + 1;
          insert into itemDataValues (value)
            select 'Saved again ' || itemID from items where itemID % ${Math.floor(count / UPDATED)} = 0 limit ${UPDATED};
          update itemData set valueID = (select valueID from itemDataValues where value = 'Saved again ' || itemData.itemID)
            where fieldID = (select fieldID from fieldsCombined where fieldName = 'title')
            and itemID in (select itemID from items where itemID % ${Math.floor(count / UPDATED)} = 0 limit ${UPDATED});
          update items set clientVersion = (select clientVersion from libraries where libraryID = items.libraryID)
            where itemID in (select itemID from items where itemID % ${Math.floor(count / UPDATED)} = 0 limit ${UPDATED});
          delete from items where itemID = 1;`);
    }
    expect(withinBudget()).toMatchObject({
      _tag: "update",
      changes: UPDATED + 1,
    });
    expect(
      index.db.get<{ count: number }>(
        "select count(*) as count from itemIndex where itemIndex match 'saved'",
      )?.count,
    ).toBe(UPDATED);
    {
      using zotero = sqlite.open({ file: "zotero.sqlite" });
      zotero.import(backup);
    }
    expect(withinBudget()).toMatchObject({ _tag: "build", done: 0 });
    expect(
      index.db.get<{ count: number }>(
        "select count(*) as count from itemIndex where itemIndex match 'saved'",
      )?.count,
    ).toBe(0);
  }, 300_000);
};

const LOCAL_TITLE =
  "the index of a local Zotero database of %i items on the SQLite Engine, at the memory budgets";

describe.each([10_000])(LOCAL_TITLE, localCases);

describe.skipIf(!LARGE_LIBRARIES).each([50_000, 100_000])(
  `${LOCAL_TITLE}${LARGE_LIBRARIES ? "" : " (skipped: set ZOTLIT_TEST_LARGE_LIBRARIES=required)"}`,
  localCases,
);

describe("a failed index write on the SQLite Engine", () => {
  effect.effect(
    "fails the sync that cannot write the index, and keeps the search of the last commit",
    () =>
      Effect.gen(function* () {
        const papers = syntheticLibrary(500);
        const { connection, search, built, revise } =
          yield* replicaWithoutIndex(papers, INDEXED_SYNC_CAP);
        yield* built;
        const searchResult = yield* search.search({
          libraryIDs: [1],
          query: "a",
          limit: 1,
        });
        expect(searchResult).toHaveLength(1);
        yield* Effect.scoped(
          Effect.map(connection.borrow, (db) =>
            ["insert", "update", "delete"].forEach((event) =>
              db.run(
                `create trigger refuseIndexRow${event} before ${event} on itemIndexItems begin select raise(abort, 'refused'); end`,
              ),
            ),
          ),
        );
        yield* Effect.flip(revise);
        const revisionHits = yield* search.search({
          libraryIDs: [1],
          query: "revision0",
          limit: 1,
        });
        expect(revisionHits).toEqual([]);
        const anyHits = yield* search.search({
          libraryIDs: [1],
          query: "a",
          limit: 1,
        });
        expect(anyHits).toHaveLength(1);
        const status = yield* search.status;
        expect(status).toEqual({
          _tag: "Ready",
          updating: false,
        });
      }),
    60_000,
  );
});
