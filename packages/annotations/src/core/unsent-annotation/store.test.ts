import { resolve } from "node:path";
import { expect, it } from "vitest";

import {
  runInElectron,
  testElectron,
} from "#__fixtures__/excerpt-image/electron-renderer.ts";

it.skipIf(!testElectron)(
  "keeps the unsent annotations in Chromium IndexedDB",
  async () => {
    const report = await runInElectron({
      entry: resolve(import.meta.dirname, "__fixtures__/store.browser.ts"),
      name: "unsentStoreTrial",
      marker: "UNSENT_STORE_RESULT",
    });

    expect(report).toEqual([
      "records survive a new start, for each target and vault",
      "a failed write rejects and keeps the record",
      "a removal keeps the records of the other targets",
      "the slot userID holds the target on the disk",
      "the store of a later version stays as it is",
    ]);
  },
  60_000,
);
