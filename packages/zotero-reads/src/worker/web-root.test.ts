import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

import { fillMissing } from "@zotlit/plugin-kernel/worker/fills.ts";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import { loadSqliteWasm } from "@zotlit/sqlite/wasm";

const require = createRequire(import.meta.url);
const wasm = await readFile(
  require.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
);

const captureStackTrace = Reflect.get(Error, "captureStackTrace") as unknown;
const restoreCaptureStackTrace = () =>
  Reflect.set(Error, "captureStackTrace", captureStackTrace);
afterEach(restoreCaptureStackTrace);

describe("the Web Worker root on Safari 18.6", () => {
  it("gives a QueryError for a failed query where Error.captureStackTrace is missing", async () => {
    Reflect.deleteProperty(Error, "captureStackTrace");
    await fillMissing(globalThis, ZOTLIT_FLOOR, { floor: () => {} });
    const engine = await loadSqliteWasm({ wasm, storage: "memory" });
    using database = engine.open({ file: "floor.sqlite" });
    let failure: unknown;
    try {
      database.db.all("select * from missing");
    } catch (error) {
      failure = error;
    }
    engine.close();
    restoreCaptureStackTrace();
    expect(failure).toMatchObject({
      name: "QueryError",
      cause: { code: "SQLITE_ERROR" },
    });
  });
});
