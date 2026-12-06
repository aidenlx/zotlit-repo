import { describe, expect, it } from "vitest";

import { devBuildStaleReason } from "#vault-plugins";

describe("devBuildStaleReason", () => {
  it("asks for a build when the development build is missing", () => {
    expect(devBuildStaleReason(undefined, [])).toBe(
      "it has no development build",
    );
  });

  it("names a source newer than the development build", () => {
    expect(
      devBuildStaleReason(100, [
        { path: "apps/resources/package.json", mtimeMs: 50 },
        { path: "packages/search-tokenizer/libraries/RUN", mtimeMs: 150 },
      ]),
    ).toBe(
      "packages/search-tokenizer/libraries/RUN is newer than its development build",
    );
  });

  it("keeps a development build newer than its sources and tests", () => {
    expect(
      devBuildStaleReason(100, [
        { path: "apps/resources/package.json", mtimeMs: 100 },
        { path: "apps/resources/scripts/pack.test.ts", mtimeMs: 150 },
      ]),
    ).toBeUndefined();
  });
});
