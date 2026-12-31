import { DateTime } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { exportTimestamp } from "./export-timestamp.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const localEpoch = (wallTime: string): number =>
  DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(wallTime, {
      timeZone: DateTime.zoneMakeLocal(),
      adjustForTimeZone: true,
    }),
  );

const cases = [
  ["2026-01-05T09:04:03.000", "20260105-090403"],
  ["2026-12-31T23:59:59.999", "20261231-235959"],
] as const;

describe("exportTimestamp", () => {
  it("formats local wall time as YYYYMMDD-HHMMSS where Temporal is undefined", () => {
    vi.stubGlobal("Temporal", undefined);
    for (const [wallTime, expected] of cases)
      expect(exportTimestamp(localEpoch(wallTime))).toBe(expected);
  });
});
