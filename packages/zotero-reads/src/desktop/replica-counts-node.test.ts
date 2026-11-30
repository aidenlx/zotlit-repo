import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, vi } from "vitest";

import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

import {
  cacheBytes,
  NO_CACHE,
  ZERO_COUNTERS,
  ZERO_SIZES,
} from "#__fixtures__/replica-count-meter.ts";
import { describeReplicaCounts } from "#__fixtures__/replica-counts.ts";

const WINDOWS = process.platform === "win32";
const root = mkdtempSync(join(tmpdir(), "zotlit-replica-counts-"));
const extension = join(
  root,
  `countprobe.${process.platform === "darwin" ? "dylib" : "so"}`,
);
beforeAll(() => {
  if (WINDOWS) return;
  const source = fileURLToPath(
    new URL("../__fixtures__/sqlite-counts.c", import.meta.url),
  );
  const headers = fileURLToPath(
    new URL("../../../search-tokenizer/sqlite", import.meta.url),
  );
  execFileSync(process.env.CC ?? "cc", [
    "-shared",
    "-fPIC",
    "-I",
    headers,
    source,
    "-o",
    extension,
  ]);
});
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
    let counters = () => ZERO_COUNTERS;
    let storage = (_reset: boolean) => ZERO_SIZES;
    let cache = () => NO_CACHE;
    const disable = Object.getOwnPropertyDescriptor(
      DatabaseSync.prototype,
      "enableLoadExtension",
    )!.value as (this: DatabaseSync, enabled: boolean) => void;
    const hook = vi
      .spyOn(DatabaseSync.prototype, "enableLoadExtension")
      .mockImplementation(function (this: DatabaseSync, enabled) {
        this.loadExtension(extension);
        disable.call(this, enabled);
        compiled = 0;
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
        counters = () => ({ compiled, ...read.get() }) as typeof ZERO_COUNTERS;
        cache = () => {
          const { pageSize, cacheSize } = pragmas.get() as {
            pageSize: number;
            cacheSize: number;
          };
          return { pageSize, cacheBytes: cacheBytes(pageSize, cacheSize) };
        };
        storage = (resetPeak) => {
          if (resetPeak) reset.get();
          return sizes.get() as typeof ZERO_SIZES;
        };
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
          close();
          counters = () => ZERO_COUNTERS;
          storage = () => ZERO_SIZES;
          cache = () => NO_CACHE;
        };
      });
    return {
      driver,
      counters: () => counters(),
      storage: (reset) => storage(reset),
      cache: () => cache(),
      close: () => hook.mockRestore(),
    };
  },
});
