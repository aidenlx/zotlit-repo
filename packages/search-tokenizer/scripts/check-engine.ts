#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { checkTokenizer, report } from "./smoke.ts";

type Statement = {
  bind(params: readonly (string | number)[]): void;
  step(): boolean;
  get(row: object): Record<string, unknown>;
  finalize(): void;
};
type Engine = {
  oo1: {
    DB: new (file: string) => {
      exec(sql: string): void;
      prepare(sql: string): Statement;
      close(): void;
    };
  };
};

const [directory] = process.argv.slice(2);
if (directory === undefined) {
  console.error("Usage: node scripts/check-engine.ts <directory>");
  process.exit(2);
}

const glue = pathToFileURL(resolve(directory, "sqlite3-node.mjs")).href;
const { default: init } = (await import(glue)) as {
  default: (options: { wasmBinary: Uint8Array }) => Promise<Engine>;
};
const engine = await init({
  wasmBinary: readFileSync(resolve(directory, "sqlite3.wasm")),
});
const db = new engine.oo1.DB(":memory:");
using _closed = { [Symbol.dispose]: () => db.close() };
const failures = checkTokenizer(
  {
    exec: (sql) => db.exec(sql),
    rows: (sql, params) => {
      const statement = db.prepare(sql);
      try {
        if (params.length > 0) statement.bind(params);
        const rows: Record<string, unknown>[] = [];
        while (statement.step()) rows.push(statement.get({}));
        return rows;
      } finally {
        statement.finalize();
      }
    },
  },
  false,
);
report(directory, failures);
