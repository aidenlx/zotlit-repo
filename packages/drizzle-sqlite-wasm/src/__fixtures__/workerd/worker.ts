import type { AnyRelations } from "drizzle-orm";

import { describeDriverConformance } from "@zotlit/db-testing/conformance";

import { installMemoryVfs } from "#__fixtures__/memory-vfs.ts";
import type { SqliteWasm, SqliteWasmDatabase } from "#index.ts";
import { loadSqliteWasm } from "#index.ts";
import { sqliteWasmTrampolines } from "#trampolines/index.ts";
import engineModule from "./sqlite3.wasm";
import { takeCases } from "./vitest.ts";

export interface CaseOutcome {
  readonly name: string;
  readonly outcome: "passed" | "skipped" | "failed";
  readonly error?: string;
}

const load = () =>
  loadSqliteWasm({
    wasm: engineModule,
    storage: "custom",
    install: installMemoryVfs,
    trampolines: sqliteWasmTrampolines,
  });

function connection(database: SqliteWasmDatabase<AnyRelations>) {
  return { db: database.db, [Symbol.dispose]: () => database.close() };
}

function describeOn(engine: SqliteWasm): void {
  let files = 0;
  const nextFile = () => `conformance-${++files}.sqlite`;
  describeDriverConformance("sqlite-wasm on custom storage in workerd", {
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
}

async function conformance(): Promise<CaseOutcome[]> {
  const engine = await load();
  try {
    describeOn(engine);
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
  } finally {
    engine.close();
  }
}

async function loadTime(): Promise<number> {
  const began = performance.now();
  const engine = await load();
  const elapsed = performance.now() - began;
  engine.close();
  return elapsed;
}

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      return new URL(request.url).pathname === "/load"
        ? Response.json({ loadMs: await loadTime() })
        : Response.json({ outcomes: await conformance() });
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.stack : String(error) },
        { status: 500 },
      );
    }
  },
};
