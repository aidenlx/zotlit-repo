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
      entry: resolve(import.meta.dirname, "store.browser-test.ts"),
      name: "unsentStoreTrial",
      marker: "UNSENT_STORE_RESULT",
    });

    expect(report).toEqual([
      "records survive a new start, for each user and vault",
      "a failed write rejects and keeps the record",
      "the store of a later version stays as it is",
    ]);
  },
  60_000,
);
