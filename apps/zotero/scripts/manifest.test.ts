import { describe, expect, it } from "vitest";

import { parseManifest } from "./manifest.ts";

const UPDATE_URL = "https://example.org/update.json";

const pkg = {
  version: "2.3.0",
  description: "ZotLit",
  zotero: {
    id: "zotlit@aidenlx.site",
    strict_min_version: "7.0",
    icon: "assets/icon.png",
  },
};

describe("parseManifest", () => {
  it("builds the Zotero manifest from the package", () => {
    expect(parseManifest(pkg, UPDATE_URL)).toMatchObject({
      manifest_version: 2,
      version: "2.3.0",
      icons: { 32: "icons/icon.png" },
      applications: { zotero: { update_url: UPDATE_URL } },
    });
  });

  it("refuses a version that is not semver", () => {
    expect(() => parseManifest({ ...pkg, version: "2.3" }, UPDATE_URL)).toThrow(
      "must be a valid semver version",
    );
  });

  it.each([
    ["id", { id: undefined }],
    ["id", { id: "zotlit@example.org" }],
    ["strict_min_version", { strict_min_version: 9 }],
  ])("refuses a bad %s", (_name, patch) => {
    expect(() =>
      parseManifest(
        { ...pkg, zotero: { ...pkg.zotero, ...patch } },
        UPDATE_URL,
      ),
    ).toThrow();
  });

  it("refuses a package without a version", () => {
    expect(() =>
      parseManifest({ ...pkg, version: undefined }, UPDATE_URL),
    ).toThrow();
  });

  it.each([undefined, ""])("refuses the icon %o", (icon) => {
    expect(() =>
      parseManifest({ ...pkg, zotero: { ...pkg.zotero, icon } }, UPDATE_URL),
    ).toThrow();
  });
});
