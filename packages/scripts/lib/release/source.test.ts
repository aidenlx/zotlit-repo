import { describe, expect, it } from "vitest";

import {
  latestStableVersion,
  offBranchRelease,
  onBranchRelease,
} from "./source.ts";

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

describe("latestStableVersion", () => {
  it("reads the newest stable tag of the product and skips pre-releases and other tags", () => {
    expect(latestStableVersion("obsidian", tags)).toBe("2.2.4");
    expect(latestStableVersion("zotero", tags)).toBe("2.2.4");
  });

  it("compares versions, not tag text", () => {
    expect(latestStableVersion("obsidian", ["2.10.0", "2.9.1"])).toBe("2.10.0");
  });
});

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

describe("offBranchRelease", () => {
  it("takes a patch of the latest stable release as a hotfix on its tag", () => {
    expect(
      offBranchRelease({ product: "zotero", version: "2.2.5", tags }),
    ).toEqual({ ok: true, baseTag: "zt-2.2.4" });
  });

  it("refuses a pre-release, which publishes from next alone", () => {
    expect(
      offBranchRelease({ product: "obsidian", version: "2.3.0-beta.1", tags }),
    ).toMatchObject({ ok: false });
  });

  it.each([
    ["the latest stable version again", "2.2.4"],
    ["an older version", "2.2.3"],
    ["a new minor version, which ships from next or stable", "2.3.0"],
  ])("refuses %s", (_, version) => {
    expect(
      offBranchRelease({ product: "obsidian", version, tags }),
    ).toMatchObject({ ok: false });
  });

  it("refuses a product with no stable release to patch", () => {
    expect(
      offBranchRelease({ product: "obsidian", version: "0.0.1", tags: [] }),
    ).toMatchObject({ ok: false });
  });
});
