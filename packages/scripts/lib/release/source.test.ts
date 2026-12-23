import { describe, expect, it } from "vitest";

import { onBranchRelease } from "./source.ts";

const tags = [
  "2.2.3",
  "2.2.4",
  "2.3.0-beta.0",
  "res-2.2.4",
  "zt-2.2.4",
  "zt-2.3.0-beta.0",
  "zt0.2.0",
  "zotero-release",
];

describe("onBranchRelease", () => {
  it.each(["2.2.5", "2.3.0-alpha.9"])(
    "refuses %s after 2.3.0-beta.0 on the same branch",
    (version) => {
      expect(
        onBranchRelease({ product: "obsidian", version, tags }),
      ).toMatchObject({
        ok: false,
        reason: expect.stringContaining("lower than 2.3.0-beta.0") as string,
      });
    },
  );

  it("takes a greater version, and the version itself when a publish runs again", () => {
    for (const version of ["2.3.0-beta.0", "2.3.0-beta.1", "2.3.0"])
      expect(onBranchRelease({ product: "zotero", version, tags })).toEqual({
        ok: true,
      });
  });

  it("takes a stable hotfix while only next has the tag of a higher version", () => {
    expect(
      onBranchRelease({
        product: "obsidian",
        version: "2.3.1",
        tags: ["2.3.0-beta.0", "2.3.0"],
      }),
    ).toEqual({ ok: true });
  });

  it("takes the first version of a product", () => {
    expect(
      onBranchRelease({ product: "reader", version: "1.0.0-beta.0", tags }),
    ).toEqual({ ok: true });
  });
});
