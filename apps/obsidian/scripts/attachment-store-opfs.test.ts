import { fileURLToPath } from "node:url";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import { anyNumber } from "@zotlit/shared/__fixtures__/matchers";

import { builtModule, exported } from "./__fixtures__/floor-worker.ts";
import { attachmentStoreRoot } from "./web-worker.ts";

const SIZE = 8 * 1024 * 1024;

it.skipIf(!testElectron)(
  "reads ranges written out of order to OPFS back as the file after the store closes, evicts bytes that have no head and no owner, keeps a file that is open, and reads a removed folder as empty",
  async () => {
    const source = exported(
      await builtModule({
        ...attachmentStoreRoot("production"),
        form: "string",
      }),
    );
    const result = await runInElectron({
      entry: fileURLToPath(
        new URL(
          "../../../packages/plugin-services/src/worker/attachment-file/attachment-store-opfs.browser-test.ts",
          import.meta.url,
        ),
      ),
      name: "attachmentStoreOpfs",
      marker: "ATTACHMENT_STORE_OPFS_RESULT",
      timeoutMs: 120_000,
      define: { __ATTACHMENT_STORE_WORKER__: JSON.stringify(source) },
    });
    onTestFailed(() => {
      process.stderr.write(
        `attachment store OPFS: ${JSON.stringify(result)}\n`,
      );
    });
    expect(result).toEqual({
      ranges: 128,
      written: 128,
      presence: [{ start: 0, end: SIZE }],
      equal: true,
      answered: 10,
      evictedLeftover: "Success",
      openFileFreed: 0,
      staged: {
        unseen: "None",
        equal: true,
        leftByCrash: 1,
        leftAfterStart: 0,
      },
      removed: { found: "None", presence: [], read: "None" },
      dead: "StoreFailed",
      readRoundTripMs: anyNumber,
    });
  },
  180_000,
);
