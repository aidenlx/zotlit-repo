import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("date formatting under temporal-polyfill", () => {
  beforeAll(async () => {
    vi.stubGlobal("Temporal", undefined);
    vi.resetModules();
    await import("temporal-polyfill/global");
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("gives the strings of the native Temporal", async () => {
    const polyfill = globalThis.Temporal;
    const shared = await import("./shared.ts");
    expect(globalThis.Temporal).toBe(polyfill);
    expect(shared.formatReleaseDate("2026-10-11")).toBe("October 11, 2026");
    expect(shared.formatReleaseDate("2026-10-11", { locale: "zh-CN" })).toBe(
      "2026年10月11日",
    );
    expect(
      shared.formatReleaseInstant("2026-10-11T23:00:00Z", { locale: "zh-CN" }),
    ).toBe("2026年10月11日");
    expect(shared.formatDayInReaderLocale("2026-12-04")).toBe(
      // 2026-12-04T00:00:00Z
      new Intl.DateTimeFormat(undefined, { timeZone: "UTC" }).format(
        1796342400000,
      ),
    );
  });
});
