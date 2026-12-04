import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import {
  anything,
  arrayContaining,
  objectContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";

it.skipIf(!testElectron)(
  "keeps OPFS data usable across slot exhaustion, failed reservation, and a capacity upgrade",
  async () => {
    const result = await runInElectron({
      entry: fileURLToPath(
        new URL(
          "../../../packages/drizzle-sqlite-wasm/src/opfs-capacity.browser-test.ts",
          import.meta.url,
        ),
      ),
      name: "opfsCapacity",
      marker: "OPFS_CAPACITY_RESULT",
      define: {
        __OPFS_WASM__: JSON.stringify(
          readFileSync(
            fileURLToPath(
              import.meta.resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"),
            ),
          ).toString("base64"),
        ),
      },
    });
    const capacity = (slots: number) =>
      arrayContaining([
        objectContaining({
          name: "StorageError",
          reason: "capacity",
          message: stringContaining(`capacity ${slots}`),
        }),
      ]);
    expect(result).toEqual({
      errors: [capacity(6), capacity(6)],
      syntax: [objectContaining({ name: "SqliteError" }), anything()],
      before: { x: 1 },
      after: { x: 2 },
      retained: { row: { x: 2 }, written: { x: 3 }, overflow: capacity(6) },
      denied: 1,
      oldRow: { x: 3 },
      overflow: capacity(8),
      freshOverflow: capacity(8),
    });
  },
  60_000,
);
