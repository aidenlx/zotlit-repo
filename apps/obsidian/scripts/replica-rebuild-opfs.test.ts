import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

const REBUILT = ["wave 1", "wave 2", "wave 3", "close 0", "close 1"];
const OK = { integrity_check: "ok" };

it.skipIf(!testElectron)(
  "restarts a language rebuild on OPFS after the Worker ends inside a wave, inside the close, before the swap and before the old file is removed",
  async () => {
    const result = await runInElectron({
      entry: fileURLToPath(
        new URL(
          "../../../packages/zotero-reads/src/worker/__fixtures__/replica-rebuild-opfs.browser.ts",
          import.meta.url,
        ),
      ),
      name: "replicaRebuildOpfs",
      marker: "REPLICA_REBUILD_OPFS_RESULT",
      timeoutMs: 60_000,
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
    const both = ["zotero-replica.sqlite", "zotero-replica-b.sqlite"];
    const built = ["zotero-replica-b.sqlite"];
    expect(result).toEqual({
      3: {
        notes: ["old"],
        integrity: OK,
        files: both,
        fetched: ["wave 2", "wave 3"],
        rebuilt: REBUILT,
        after: built,
      },
      5: {
        notes: ["old"],
        integrity: OK,
        files: both,
        fetched: [],
        rebuilt: REBUILT,
        after: built,
      },
      6: { notes: REBUILT, integrity: OK, files: built },
      7: { notes: REBUILT, integrity: OK, files: built },
    });
  },
  120_000,
);
