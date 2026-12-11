import type { ZoteroDatabase } from "@zotlit/db";
import { openWasmClient } from "@zotlit/db/client/wasm";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";
import { sqliteWasmTrampolines } from "@zotlit/drizzle-sqlite-wasm/trampolines";
import type { RowStore } from "@zotlit/page-store";
import { openPageStore } from "@zotlit/page-store";
import { durableObjectRowStore } from "@zotlit/page-store/durable-object";
import engineModule from "@zotlit/search-tokenizer/libraries/sqlite-engine.wasm";

import { searchStatement } from "#__fixtures__/search.ts";
import production from "#index.ts";
import { Replica } from "#replica.ts";

export interface TextHits {
  readonly storageRows: number;
  readonly copyRows: number;
  readonly tables: readonly string[];
}

let incarnations = 0;

const decoder = new TextDecoder("utf-8", { fatal: false });

const asText = (value: unknown): string =>
  value instanceof ArrayBuffer || ArrayBuffer.isView(value)
    ? decoder.decode(value)
    : String(value);

export class TestReplica extends Replica {
  readonly #stores: RowStore[] = [];
  #failChunkWrites = false;
  readonly #incarnation = ++incarnations;

  incarnation(): number {
    return this.#incarnation;
  }

  protected override rowStore(): RowStore {
    const store = super.rowStore();
    this.#stores.push(store);
    return {
      ...store,
      writeChunk: (file, chunk) => {
        if (this.#failChunkWrites)
          throw new Error("SQLITE_IOERR: the test refuses this chunk write");
        store.writeChunk(file, chunk);
      },
    };
  }

  failChunkWrites(): void {
    this.#failChunkWrites = true;
  }

  rowCounts(): { read: number; written: number } {
    return this.#stores.reduce(
      (total, { rows }) => ({
        read: total.read + rows.read,
        written: total.written + rows.written,
      }),
      { read: 0, written: 0 },
    );
  }

  storedRows(): number {
    const tables = this.ctx.storage.sql
      .exec("select name from sqlite_master where type = 'table' and name not like '_cf_%' and name not like 'sqlite_%'")
      .toArray();
    return tables.reduce(
      (total, { name }) =>
        total +
        Number(
          this.ctx.storage.sql.exec(`select count(*) as n from "${String(name)}"`).toArray()[0]!.n,
        ),
      0,
    );
  }

  async findText(text: string): Promise<TextHits> {
    const sql = this.ctx.storage.sql;
    const tables: string[] = [];
    let storageRows = 0;
    for (const { name } of sql
      .exec("select name from sqlite_master where type = 'table' and name not like '_cf_%' and name not like 'sqlite_%'")
      .toArray()) {
      for (const row of sql.exec(`select * from "${String(name)}"`).toArray())
        if (Object.values(row).some((value) => asText(value).includes(text))) {
          storageRows++;
          tables.push(`storage:${String(name)}`);
        }
    }
    let copyRows = 0;
    await this.#readStoredCopy((file, db) => {
      const names = db.all<{ name: string }>(
        "select name from sqlite_master where type = 'table'",
      );
      for (const { name } of names)
        for (const row of db.all<Record<string, unknown>>(`select * from "${name}"`))
          if (Object.values(row).some((value) => asText(value).includes(text))) {
            copyRows++;
            tables.push(`${file}:${name}`);
          }
    });
    return { storageRows, copyRows, tables: [...new Set(tables)] };
  }

  async search(match: string): Promise<string[]> {
    const keys: string[] = [];
    await this.#readStoredCopy((_file, db) => {
      if (db.all("select 1 from sqlite_master where name = 'itemIndex'").length === 0) return;
      keys.push(...db.all<{ key: string }>(searchStatement(match)).map(({ key }) => key));
    });
    return keys;
  }

  async #readStoredCopy(read: (file: string, db: ZoteroDatabase) => void): Promise<void> {
    const files = this.ctx.storage.sql
      .exec("select file from page_store_files")
      .toArray()
      .map(({ file }) => String(file))
      .filter((file) => !/-(?:journal|wal|shm)$/u.test(file));
    const pages = openPageStore(durableObjectRowStore(this.ctx.storage));
    const engine = await loadSqliteWasm({
      wasm: engineModule,
      storage: "custom",
      install: pages.install,
      trampolines: sqliteWasmTrampolines,
    });
    try {
      for (const file of files) {
        const database = openWasmClient(engine, { file });
        try {
          read(file, database.db);
        } finally {
          database.close();
        }
      }
    } finally {
      engine.close();
    }
  }
}

interface Env {
  readonly REPLICA: {
    idFromName(name: string): unknown;
    get(id: unknown): Record<string, (...args: unknown[]) => Promise<unknown>>;
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/production") return production.fetch();
    const { object, method, args } = (await request.json()) as {
      object: string;
      method: string;
      args: unknown[];
    };
    const stub = env.REPLICA.get(env.REPLICA.idFromName(object));
    try {
      return Response.json({ value: (await stub[method]!(...args)) ?? null });
    } catch (error) {
      return Response.json({
        error: Error.isError(error) ? error.message : String(error),
      });
    }
  },
};
