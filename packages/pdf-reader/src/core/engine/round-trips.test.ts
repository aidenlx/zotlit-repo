import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron, testElectron } from "@zotlit/electron-renderer";

import type { RoundTrips } from "./__fixtures__/round-trips.browser.ts";

import { binaryAssets, readerAlias } from "#test/vite.ts";

it.skipIf(!testElectron)(
  "reads the first and the last chunk of a ranged source together, and each of pages 2 to 11 in one request at most",
  async () => {
    const report = (await runInElectron({
      entry: resolve(
        import.meta.dirname,
        "__fixtures__/round-trips.browser.ts",
      ),
      name: "pdfReaderRoundTrips",
      marker: "PDF_READER_ROUND_TRIPS",
      plugins: [binaryAssets],
      alias: readerAlias,
      timeoutMs: 60_000,
    })) as RoundTrips;
    expect(report.headAndTailTogether).toBe(true);
    expect(report.laterPages).toBeLessThanOrEqual(10);
  },
  90_000,
);
