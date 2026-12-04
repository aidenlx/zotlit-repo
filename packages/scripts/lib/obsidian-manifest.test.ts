import { describe, expect, it } from "vitest";

import {
  parseManifest,
  parseMinElectronVersion,
  parseMobileFloor,
} from "./obsidian-manifest.ts";

const pkg = {
  version: "2.3.0",
  description: "ZotLit",
  author: "aidenlx",
  obsidian: {
    id: "zotlit",
    name: "ZotLit",
    minAppVersion: "1.15.1",
    minElectronVersion: "43.0.0",
    mobileFloor: { androidWebView: "133", ios: "18.6" },
    isDesktopOnly: false,
  },
};

describe("obsidian manifest", () => {
  it("reads the manifest, the Electron floor and the mobile floor", () => {
    expect(parseManifest(pkg)).toMatchObject({
      id: "zotlit",
      version: "2.3.0",
      isDesktopOnly: false,
    });
    expect(parseMinElectronVersion(pkg)).toBe("43.0.0");
    expect(parseMobileFloor(pkg)).toEqual({
      androidWebView: "133",
      ios: "18.6",
    });
  });

  it("refuses a version that is not semver", () => {
    expect(() => parseManifest({ ...pkg, version: "2.3" })).toThrow(
      "must be a valid semver version",
    );
  });

  it.each([
    { androidWebView: "v133", ios: "18.6" },
    { androidWebView: "133", ios: "18" },
  ])("refuses the mobile floor %o", (mobileFloor) => {
    expect(() =>
      parseMobileFloor({ obsidian: { ...pkg.obsidian, mobileFloor } }),
    ).toThrow();
  });
});
