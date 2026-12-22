import { fileURLToPath } from "node:url";
import { expect, it, onTestFailed } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";
import { anyNumber } from "@zotlit/shared/__fixtures__/matchers";

import { builtModule, exported } from "./__fixtures__/floor-worker.ts";
import { attachmentStoreRoot } from "./web-worker.ts";

const SIZE = 8 * 1024 * 1024;

it.skipIf(!testElectron)(
  "reads ranges written out of order to OPFS back as the file after the store closes, evicts bytes that have no head and no owner, keeps open files and shared files after a stale Drop, reads a removed folder as empty, keeps a second Worker's open file through takeover, releases a failed Open when the owner stops, and answers a page read while it counts 500 files",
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
      shared: {
        nameAfterReplace: `Paper\n${"2".repeat(32)}`,
        freed: 0,
        kept: SIZE,
        equal: true,
      },
      staged: {
        unseen: "None",
        equal: true,
        leftByCrash: 1,
        leftAfterStart: 0,
      },
      removed: { found: "None", presence: [], read: "None" },
      held: {
        during: { usage: { kept: 0, notKept: 65536 }, freed: 0, read: "Some" },
        freed: 0,
        read: "Some",
        closed: 65536,
      },
      stopped: {
        tag: "StoreFailed",
        message: "The attachment store worker stopped during the request",
        freed: 65536,
      },
      dead: "StoreFailed",
      readRoundTripMs: anyNumber,
      many: { kept: 0, notKept: 500 * 1024 },
      usageOfManyMs: anyNumber,
      readWhileCounting: { read: "Some", beforeCount: true },
    });
  },
  180_000,
);
