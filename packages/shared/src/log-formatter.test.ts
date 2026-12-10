import { DateTime } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LogRecord } from "./log-formatter.ts";
import { devToolsFormatter } from "./log-formatter.ts";

const record = (timestamp: number): LogRecord => ({
  category: ["zotlit", "test"],
  level: "info",
  message: ["hello"],
  rawMessage: "hello",
  properties: {},
  timestamp,
});

const timestampOf = (timestamp: number): string => {
  const [formatString] = devToolsFormatter(record(timestamp));
  return String(formatString).slice("%c".length).split("%c")[0]!;
};

const localEpoch = (wallTime: string): number =>
  DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(wallTime, {
      timeZone: DateTime.zoneMakeLocal(),
      adjustForTimeZone: true,
    }),
  );

const cases = [
  ["2026-01-15T09:05:07.000", "09:05:07.000"],
  ["2026-07-04T14:18:23.708", "14:18:23.708"],
  ["2026-12-10T00:00:00.999", "00:00:00.999"],
  ["2026-03-01T23:59:59.999", "23:59:59.999"],
] as const;

const RealTemporal = (globalThis as { Temporal?: typeof Temporal }).Temporal;

describe("devToolsFormatter timestamp", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("formats local wall time as HH:MM:SS.mmm where Temporal is undefined", () => {
    vi.stubGlobal("Temporal", undefined);
    for (const [wallTime, expected] of cases) {
      expect(timestampOf(localEpoch(wallTime))).toBe(expected);
    }
  });

  it.skipIf(RealTemporal === undefined)(
    "matches the text of the Temporal plain time",
    () => {
      for (const [wallTime] of cases) {
        const epoch = localEpoch(wallTime);
        const expected = RealTemporal!.Instant.fromEpochMilliseconds(epoch)
          .toZonedDateTimeISO(RealTemporal!.Now.timeZoneId())
          .toPlainTime()
          .toString({ smallestUnit: "millisecond" });
        expect(timestampOf(epoch)).toBe(expected);
      }
    },
  );
});
