import { expect, it } from "vitest";

import { WORK_UNIT_NS } from "@zotlit/item-query";

import {
  CLOUDFLARE_CPU_FACTOR,
  ENGINE_QUERY_LIMIT_MS,
  QUERY_TIME_LIMIT_MS,
  QUERY_CANCEL_MS,
  QUERY_WORK_LIMIT,
} from "#limits.ts";

it("stops the work of a query on Cloudflare within half a second between pauses", () => {
  expect(QUERY_WORK_LIMIT).toBe(5_400_000);
  const cloudflareMs =
    (QUERY_WORK_LIMIT * WORK_UNIT_NS * CLOUDFLARE_CPU_FACTOR) / 1_000_000;
  expect(QUERY_CANCEL_MS).toBe(500);
  expect(cloudflareMs).toBeLessThanOrEqual(QUERY_CANCEL_MS);
});

it("leaves time for the cancel and the answer before the caller stops waiting", () => {
  expect(QUERY_TIME_LIMIT_MS + QUERY_CANCEL_MS).toBeLessThan(
    ENGINE_QUERY_LIMIT_MS,
  );
});
