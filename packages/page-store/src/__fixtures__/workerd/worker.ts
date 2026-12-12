import { sql } from "drizzle-orm";

import { describeDriverConformance } from "@zotlit/db-testing/conformance";
import { openWasmClient } from "@zotlit/db/client/wasm";
import { createReplica } from "@zotlit/db/replica";
import type { SqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { sqliteWasmTrampolines } from "@zotlit/drizzle-sqlite-wasm/trampolines";

import type { DurableObjectSqlStorage } from "#durable-object.ts";
import { durableObjectRowStore } from "#durable-object.ts";
import type { PageStore, RowStore } from "#index.ts";
import { openPageStore } from "#index.ts";
import { libraryWave } from "./library.ts";
import engineModule from "./sqlite3.wasm";
import { takeCases } from "./vitest.ts";

export interface CaseOutcome {
  readonly name: string;
  readonly outcome: "passed" | "skipped" | "failed";
  readonly error?: string;
}

export interface RowWrites {
  chunks: number;
  newChunks: number;
  repeatedInCommit: number;
  facts: number;
}

export interface BuildOutcome {
  readonly fileBytes: number;
  readonly transactions: number;
  readonly items: number;
  readonly writes: RowWrites;
  readonly rowsWritten: number;
  readonly rowsRead: number;
  readonly rawBytesPut: number;
  readonly storedBytesPut: number;
  readonly dirtyPeakBytes: number;
  readonly chunkRows: number;
  readonly storedBytes: number;
  readonly databaseSize: number;
}

export interface CrashState {
  readonly instance: string;
  readonly notes: number;
  readonly integrity: string;
  readonly stagedRows?: number;
  readonly writes?: number;
}

export interface WalState extends CrashState {
  readonly walRefusal?: string;
}

export interface SideFileState extends CrashState {
  readonly attachError?: string;
}

interface DurableObjectState {
  readonly storage: DurableObjectSqlStorage & { readonly sql: { readonly databaseSize: number } };
  abort(reason?: string): void;
}

const REPLICA_PRAGMAS =
  "pragma page_size = 4096; pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma synchronous = normal; pragma foreign_keys = off; pragma temp_store = file; pragma cache_size = -4096";
const TARGET_BYTES = 10 * 1000 * 1000;
const NOTES = 3000;
const SIDE_FILE_NOTES = 500;

const fill = (from: number, to: number) =>
  `with recursive n(i) as (select ${from} union all select i + 1 from n where i < ${to}) insert into notes (id, body) select i, hex(randomblob(150)) || i from n`;

function connection(database: { db: unknown; close(): void }) {
  return { db: database.db as never, [Symbol.dispose]: () => database.close() };
}

export class PageStoreObject {
  readonly #ctx: DurableObjectState;
  readonly #instance = String(Math.random());
  #abortAfter = 0;
  #failAfter = 0;
  #spillBytes: number | undefined;
  #stops = 0;
  #writes: RowWrites = { chunks: 0, newChunks: 0, repeatedInCommit: 0, facts: 0 };

  constructor(ctx: DurableObjectState) {
    this.#ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      switch (url.pathname) {
        case "/conformance":
          return Response.json({ outcomes: await this.#conformance() });
        case "/build":
          return Response.json(await this.#build());
        case "/commit":
          this.#abortAfter = Number(url.searchParams.get("abortAfter") ?? 0);
          this.#failAfter = Number(url.searchParams.get("failAfter") ?? 0);
          this.#spillBytes = url.searchParams.has("spillBytes")
            ? Number(url.searchParams.get("spillBytes"))
            : undefined;
          return Response.json(await this.#commit());
        case "/wal":
          return Response.json(await this.#wal());
        case "/side-file":
          return Response.json(await this.#sideFile());
        case "/abort":
          this.#ctx.abort("the test restarts the object");
          return new Response(null, { status: 500 });
        default:
          return Response.json(await this.#state());
      }
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.stack : String(error) },
        { status: 500 },
      );
    }
  }

  #rows(): RowStore {
    const rows = durableObjectRowStore(this.#ctx.storage);
    const stored = new Set(
      this.#ctx.storage.sql
        .exec("select file, chunk from page_store_chunks")
        .toArray()
        .map(({ file, chunk }) => `${String(file)}:${Number(chunk)}`),
    );
    let inCommit = new Set<string>();
    const stopHere = () => {
      if (++this.#stops >= this.#abortAfter && this.#abortAfter > 0)
        this.#ctx.abort("the test stops the object in the middle of a commit");
    };
    return {
      ...rows,
      writeStaged: (file, chunk) => {
        rows.writeStaged(file, chunk);
        stopHere();
      },
      writeChunk: (file, chunk) => {
        rows.writeChunk(file, chunk);
        if (this.#spillBytes !== undefined) stopHere();
        const at = `${file}:${chunk.index}`;
        this.#writes.chunks++;
        if (!stored.has(at)) this.#writes.newChunks++;
        if (inCommit.has(at)) this.#writes.repeatedInCommit++;
        stored.add(at);
        inCommit.add(at);
        if (
          this.#spillBytes === undefined &&
          this.#abortAfter > 0 &&
          this.#writes.chunks >= this.#abortAfter
        )
          this.#ctx.abort("the test stops the object in the middle of a commit");
        if (this.#failAfter > 0 && this.#writes.chunks >= this.#failAfter)
          throw new Error("the test fails a chunk write in the middle of a commit");
      },
      writeFile: (file, facts) => {
        rows.writeFile(file, facts);
        this.#writes.facts++;
      },
      transaction: (body) => {
        inCommit = new Set();
        return rows.transaction(body);
      },
    };
  }

  async #engine(pages: PageStore): Promise<SqliteWasm> {
    return loadSqliteWasm({
      wasm: engineModule,
      storage: "custom",
      install: pages.install,
      trampolines: sqliteWasmTrampolines,
    });
  }

  async #conformance(): Promise<CaseOutcome[]> {
    using engine = await this.#engine(openPageStore(this.#rows()));
    let files = 0;
    const nextFile = () => `conformance-${++files}.sqlite`;
    describeDriverConformance("sqlite-wasm on the page store in a Durable Object", {
      open: (setup) => {
        const database = engine.open({ file: nextFile() });
        database.exec(setup);
        return connection(database);
      },
      openReadOnly: (setup) => {
        const file = nextFile();
        const writer = engine.open({ file });
        writer.exec(setup);
        writer.close();
        return connection(engine.open({ file, readOnly: true }));
      },
      openShared: (setup) => {
        const file = nextFile();
        const writer = engine.open({ file });
        writer.exec(setup);
        return [connection(writer), connection(engine.open({ file }))];
      },
    });
    const outcomes: CaseOutcome[] = [];
    for (const { name, run } of takeCases()) {
      if (!run) {
        outcomes.push({ name, outcome: "skipped" });
        continue;
      }
      try {
        await run();
        outcomes.push({ name, outcome: "passed" });
      } catch (error) {
        outcomes.push({ name, outcome: "failed", error: String(error) });
      }
    }
    return outcomes;
  }

  async #build(): Promise<BuildOutcome> {
    const pages = openPageStore(this.#rows());
    using engine = await this.#engine(pages);
    using database = openWasmClient(engine, { file: "replica.sqlite" });
    database.exec(REPLICA_PRAGMAS);
    pages.takeCounters();
    this.#writes = { chunks: 0, newChunks: 0, repeatedInCommit: 0, facts: 0 };
    database.exec("begin");
    createReplica(database.db);
    database.exec("commit");
    let transactions = 1;
    let items = 0;
    const fileBytes = () =>
      Number(database.db.get<{ bytes: number }>(sql`select page_count * page_size as bytes from pragma_page_count(), pragma_page_size()`)?.bytes);
    while (fileBytes() < TARGET_BYTES) {
      database.exec("begin");
      items += libraryWave(database.db, transactions);
      database.exec("commit");
      transactions++;
    }
    const counters = pages.takeCounters();
    const [stored] = this.#ctx.storage.sql
      .exec("select count(*) as chunkRows, sum(length(data)) as storedBytes from page_store_chunks where file = '/replica.sqlite'")
      .toArray();
    return {
      fileBytes: fileBytes(),
      transactions,
      items,
      writes: this.#writes,
      ...counters,
      chunkRows: Number(stored?.chunkRows),
      storedBytes: Number(stored?.storedBytes),
      databaseSize: this.#ctx.storage.sql.databaseSize,
    };
  }

  async #commit(): Promise<CrashState> {
    using engine = await this.#engine(
      openPageStore(this.#rows(), { spillBytes: this.#spillBytes }),
    );
    using database = engine.open({ file: "crash.sqlite" });
    database.exec(
      "pragma locking_mode = exclusive; pragma journal_mode = truncate; pragma cache_size = -256; create table if not exists notes (id integer primary key, body text not null)",
    );
    const count = Number(database.db.get<{ n: number }>("select count(*) as n from notes")?.n);
    this.#writes.chunks = 0;
    this.#stops = 0;
    database.exec(`begin; ${fill(count + 1, count + NOTES)}; commit`);
    return { ...this.#read(database), writes: this.#stops };
  }

  async #wal(): Promise<WalState> {
    using engine = await this.#engine(openPageStore(this.#rows()));
    using database = engine.open({ file: "crash.sqlite" });
    database.exec(
      "pragma locking_mode = exclusive; pragma journal_mode = truncate; create table notes (id integer primary key, body text not null)",
    );
    let walRefusal: string | undefined;
    try {
      database.exec("pragma journal_mode = wa");
    } catch (error) {
      walRefusal = String(error);
    }
    database.exec(`begin; ${fill(1, NOTES)}; commit`);
    return { walRefusal, ...this.#read(database) };
  }

  async #sideFile(): Promise<SideFileState> {
    using engine = await this.#engine(openPageStore(this.#rows()));
    using database = engine.open({ file: "crash.sqlite" });
    database.exec(
      "pragma locking_mode = exclusive; create table notes (id integer primary key, body text not null)",
    );
    let attachError: string | undefined;
    try {
      database.exec(
        "attach '/crash.sqlite-wal' as side; create table side.junk (x); insert into side.junk values (1); detach side",
      );
    } catch (error) {
      attachError = String(error);
    }
    database.exec("pragma locking_mode = normal");
    database.db.get("select count(*) from notes");
    database.exec(`pragma locking_mode = exclusive; begin; ${fill(1, SIDE_FILE_NOTES)}; commit`);
    return { attachError, ...this.#read(database) };
  }

  async #state(): Promise<CrashState> {
    using engine = await this.#engine(openPageStore(this.#rows()));
    using database = engine.open({ file: "crash.sqlite" });
    return {
      ...this.#read(database),
      stagedRows: Number(
        this.#ctx.storage.sql
          .exec("select count(*) as n from page_store_staged")
          .toArray()[0]?.n,
      ),
    };
  }

  #read(database: { db: { get<T>(query: string): T | undefined } }): CrashState {
    return {
      instance: this.#instance,
      notes: Number(database.db.get<{ n: number }>("select count(*) as n from notes")?.n),
      integrity: String(
        database.db.get<{ integrity_check: string }>("pragma integrity_check")?.integrity_check,
      ),
    };
  }
}

interface Env {
  readonly PAGES: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const name = new URL(request.url).searchParams.get("object") ?? "default";
    return env.PAGES.get(env.PAGES.idFromName(name)).fetch(request);
  },
};
