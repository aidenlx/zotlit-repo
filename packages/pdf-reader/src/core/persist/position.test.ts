import type { ReaderHost } from "#/core/host.ts";
import { expect, it } from "vitest";

import { readPosition, writePosition } from "#/core/persist/position.ts";

function hostWith(positions: unknown): ReaderHost {
  const values = new Map<string, unknown>([["positions", positions]]);
  return {
    storage: {
      get: (key) => values.get(key),
      set: (key, value) => {
        values.set(key, value);
      },
    },
  } satisfies Partial<ReaderHost> as ReaderHost;
}

it("reads a position kept before positions kept a zoom, and keeps the zoom of a later one", () => {
  const old = {
    fingerprint: "A",
    pageIndex: 1,
    left: 0,
    top: 735,
    spread: "none",
  } as const;
  const host = hostWith([old]);
  expect(readPosition(host, "A")).toEqual(old);
  writePosition(host, { ...old, fingerprint: "B", zoom: 1.6 });
  writePosition(host, { ...old, fingerprint: "C", zoom: "page-fit" });
  expect(
    ["A", "B", "C"].map((fingerprint) => readPosition(host, fingerprint)),
  ).toEqual([
    old,
    { ...old, fingerprint: "B", zoom: 1.6 },
    { ...old, fingerprint: "C", zoom: "page-fit" },
  ]);
});
