import type { Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { describe, expect, it, vi } from "vitest";

import { wasmReplicaDriver } from "./replica-driver-wasm.ts";

import { wasmCountProbe } from "#__fixtures__/replica-count-wasm.ts";
import {
  countOutside,
  describeReplicaCounts,
} from "#__fixtures__/replica-counts.ts";
import { loadSearchEngine } from "#__fixtures__/web-api.ts";

let probe: ReturnType<typeof wasmCountProbe>;
vi.mock("@sqlite.org/sqlite-wasm", async (original) => {
  const module = await original<typeof import("@sqlite.org/sqlite-wasm")>();
  return {
    default: async (...args: []) => {
      const sqlite: Sqlite3Static = await module.default(...args);
      probe = wasmCountProbe(sqlite);
      return sqlite;
    },
  };
});

describeReplicaCounts("wasm", {
  baseline: new URL("./replica-counts.wasm.json", import.meta.url),
  setup: async () => {
    const engine = await loadSearchEngine();
    return {
      ...probe,
      driver: wasmReplicaDriver(engine, {
        tokenizerVersion: 1,
      }),
      close: () => engine.close(),
    };
  },
});

describe("the count ceiling", () => {
  it("accepts reductions and applies the margin only to pages and bytes", () => {
    expect(countOutside("compiled", 999, 1_000)).toBe(false);
    expect(countOutside("compiled", 1_001, 1_000)).toBe(true);
    expect(countOutside("misses", 1_050, 1_000)).toBe(false);
    expect(countOutside("misses", 1_051, 1_000)).toBe(true);
    expect(countOutside("peakLogBytes", 1, 0)).toBe(true);
  });
});
