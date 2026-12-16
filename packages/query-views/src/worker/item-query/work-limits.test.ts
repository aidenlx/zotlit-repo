import { expect, it } from "vitest";

import {
  DESKTOP_QUERY_WORK_LIMIT,
  PHONE_QUERY_WORK_LIMIT,
} from "./work-limits.ts";

it("gives the desktop and the phone 30 s of CPU time, the phone at 4 times the time of a unit", () => {
  expect(DESKTOP_QUERY_WORK_LIMIT).toBe(2_100_000_000);
  expect(PHONE_QUERY_WORK_LIMIT).toBe(530_000_000);
});
