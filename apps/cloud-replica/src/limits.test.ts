import { expect, it } from "vitest";

import { WORK_UNIT_NS } from "@zotlit/item-query";

import {
  CLOUDFLARE_CPU_FACTOR,
  ENGINE_QUERY_LIMIT_MS,
  QUERY_READ_SHARE,
  QUERY_WORK_LIMIT,
} from "#limits.ts";

it("stops the work of a query on Cloudflare within its share of the time of the engine call", () => {
  expect(QUERY_WORK_LIMIT).toBe(240_000_000);
  const cloudflareMs =
    (QUERY_WORK_LIMIT * WORK_UNIT_NS * CLOUDFLARE_CPU_FACTOR) / 1_000_000;
  expect(cloudflareMs).toBeLessThanOrEqual(
    ENGINE_QUERY_LIMIT_MS * (1 - QUERY_READ_SHARE),
  );
});
