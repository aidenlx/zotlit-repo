import { expect, it } from "vitest";

import {
  ENGINE_QUERY_LIMIT_MS,
  QUERY_CANCEL_MS,
  QUERY_TIME_LIMIT_MS,
} from "#limits.ts";

it("leaves time for the cancel and the answer before the caller stops waiting", () => {
  expect(QUERY_TIME_LIMIT_MS + QUERY_CANCEL_MS).toBeLessThan(
    ENGINE_QUERY_LIMIT_MS,
  );
});
