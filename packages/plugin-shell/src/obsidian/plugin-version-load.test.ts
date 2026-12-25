import { expect, it, vi } from "vitest";

it("builds no regular expression when the version check loads", async () => {
  let built = 0;
  vi.stubGlobal(
    "RegExp",
    new Proxy(RegExp, {
      construct: (target, args: [string, string?]) => {
        built++;
        return new target(...args);
      },
    }),
  );
  try {
    const { versionCheck } = await import("./plugin-version.ts");
    expect(built).toBe(0);
    expect(
      versionCheck({ version: "2.2.6", development: false }, "2.2.7").kind,
    ).toBe("older");
  } finally {
    vi.unstubAllGlobals();
  }
});
