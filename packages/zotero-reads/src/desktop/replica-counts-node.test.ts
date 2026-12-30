import type { ZERO_COUNTERS } from "#__fixtures__/replica-count-meter.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, vi } from "vitest";

import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { unpackSqliteHeaders } from "@zotlit/search-tokenizer/sqlite-headers.ts";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

import {
  cacheBytes,
  NO_CACHE,
  ZERO_SIZES,
} from "#__fixtures__/replica-count-meter.ts";
import { describeReplicaCounts } from "#__fixtures__/replica-counts.ts";

const WINDOWS = process.platform === "win32";
const CC_COMPILE_TIMEOUT_MS = 60_000;
const root = mkdtempSync(join(tmpdir(), "zotlit-replica-counts-"));
const extension = join(
  root,
  `countprobe.${process.platform === "darwin" ? "dylib" : "so"}`,
);
beforeAll(async () => {
  if (WINDOWS) return;
  const source = fileURLToPath(
    new URL("../__fixtures__/sqlite-counts.c", import.meta.url),
  );
  await unpackSqliteHeaders(root);
  execFileSync(process.env.CC ?? "cc", [
    "-shared",
    "-fPIC",
    "-I",
    root,
    source,
    "-o",
    extension,
  ]);
}, CC_COMPILE_TIMEOUT_MS);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describeReplicaCounts("native", {
  baseline: new URL("./replica-counts.node.json", import.meta.url),
  skip: WINDOWS,
  setup: async () => {
    const library = hostLibrary();
    if (!library) throw new Error("Missing native Search Tokenizer");
    const driver = nodeReplicaDriver(mkdtempSync(join(root, "library-")), {
      searchTokenizer: { library, version: 1 },
    });
    let compiled = 0;
    const live: {
      counters: () => Omit<typeof ZERO_COUNTERS, "compiled">;
      storage: (reset: boolean) => typeof ZERO_SIZES;
      cache: () => typeof NO_CACHE;
    }[] = [];
    const retired = { statements: 0, misses: 0, writes: 0, changes: 0 };
    const retiredPeaks = { peakFileBytes: 0, peakLogBytes: 0 };
    const counters = () => {
      const sum = { ...retired };
      for (const connection of live)
        for (const [key, value] of Object.entries(connection.counters()))
          sum[key as keyof typeof sum] += Number(value);
      return { compiled, ...sum };
    };
    const storage = (reset: boolean) => {
      if (reset) {
        retiredPeaks.peakFileBytes = 0;
        retiredPeaks.peakLogBytes = 0;
      }
      const sum = { ...ZERO_SIZES, ...retiredPeaks };
      for (const connection of live)
        for (const [key, value] of Object.entries(connection.storage(reset)))
          sum[key as keyof typeof sum] += Number(value);
      return sum;
    };
    const disable = Object.getOwnPropertyDescriptor(
      DatabaseSync.prototype,
      "enableLoadExtension",
    )!.value as (this: DatabaseSync, enabled: boolean) => void;
    const hook = vi
      .spyOn(DatabaseSync.prototype, "enableLoadExtension")
      .mockImplementation(function (this: DatabaseSync, enabled) {
        this.loadExtension(extension);
        disable.call(this, enabled);
        const read = this.prepare(
          "select count_probe(0) as statements, count_probe(8) as misses, count_probe(9) as writes, count_probe(1) as changes",
        );
        const sizes = this.prepare(
          "select count_probe(2) as fileBytes, count_probe(3) as logBytes, count_probe(4) as peakFileBytes, count_probe(5) as peakLogBytes",
        );
        const reset = this.prepare("select count_probe(6)");
        const pragmas = this.prepare(
          "-- the cache of the connection\nselect page_size as pageSize, cache_size as cacheSize from pragma_page_size, pragma_cache_size",
        );
        const connection = {
          counters: () => read.get() as Omit<typeof ZERO_COUNTERS, "compiled">,
          cache: () => {
            const { pageSize, cacheSize } = pragmas.get() as {
              pageSize: number;
              cacheSize: number;
            };
            return { pageSize, cacheBytes: cacheBytes(pageSize, cacheSize) };
          },
          storage: (resetPeak: boolean) => {
            if (resetPeak) reset.get();
            return sizes.get() as typeof ZERO_SIZES;
          },
        };
        live.push(connection);
        const prepare = this.prepare.bind(this);
        this.prepare = (sql) => {
          compiled++;
          return prepare(sql);
        };
        const exec = this.exec.bind(this);
        this.exec = (sql) => {
          const before = counters().statements;
          exec(sql);
          compiled += counters().statements - before;
        };
        const close = this.close.bind(this);
        this.close = () => {
          const ended = connection.counters();
          for (const key of Object.keys(retired) as (keyof typeof retired)[])
            retired[key] += Number(ended[key]);
          const peaks = connection.storage(false);
          retiredPeaks.peakFileBytes += Number(peaks.peakFileBytes);
          retiredPeaks.peakLogBytes += Number(peaks.peakLogBytes);
          live.splice(live.indexOf(connection), 1);
          close();
        };
      });
    return {
      driver,
      counters,
      storage,
      cache: () => live.at(-1)?.cache() ?? NO_CACHE,
      close: () => hook.mockRestore(),
    };
  },
});
