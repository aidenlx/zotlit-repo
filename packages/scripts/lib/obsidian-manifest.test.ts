import { describe, expect, it } from "vitest";

import {
  manifestSourceErrors,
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

describe("manifestSourceErrors", () => {
  const errorsOf = (change: object, obsidian: object = {}) =>
    manifestSourceErrors({
      file: "apps/reader/package.json",
      data: {
        ...pkg,
        description: "Read your PDFs.",
        ...change,
        obsidian: { ...pkg.obsidian, ...obsidian },
      },
      obsidianTypes: "1.14.4",
    });

  it("accepts a correct package.json", () => {
    expect(errorsOf({})).toEqual([]);
    expect(errorsOf({ description: "Reload plugins in development." })).toEqual(
      [],
    );
    expect(errorsOf({}, { fundingUrl: { Sponsor: "https://a.b" } })).toEqual(
      [],
    );
  });

  it("names the file, the path and the value to write for each missing or wrong field", () => {
    expect(
      errorsOf(
        { author: undefined, version: "2.3", authorUrl: 1 },
        {
          id: 1,
          name: undefined,
          minAppVersion: "1.15",
          isDesktopOnly: "false",
          fundingUrl: { Sponsor: 1 },
        },
      ).sort(),
    ).toEqual([
      "apps/reader/package.json: author: write the name of the author as a string.",
      "apps/reader/package.json: authorUrl: write a URL as a string, or remove it.",
      "apps/reader/package.json: obsidian.fundingUrl: write a URL as a string, or an object that gives a URL string for each label, or remove it.",
      "apps/reader/package.json: obsidian.id: write the plugin id as a string.",
      "apps/reader/package.json: obsidian.isDesktopOnly: write true or false.",
      "apps/reader/package.json: obsidian.minAppVersion: write the oldest supported Obsidian version, such as 1.15.1.",
      "apps/reader/package.json: obsidian.name: write the plugin name as a string.",
      "apps/reader/package.json: version: write a semver version, such as 2.3.0.",
    ]);
    expect(errorsOf({ description: undefined })).toEqual([
      "apps/reader/package.json: description: write what the plugin does, as a string.",
    ]);
  });

  it.each([
    ["Obsidian Reader", 'the word "Obsidian"'],
    ["Obsi Reader", 'parts of "Obsidian"'],
    ["Zotsidian", 'parts of "Obsidian"'],
    ["Observer", 'parts of "Obsidian"'],
    ["Reader Plugin", 'the word "Plugin"'],
  ])("refuses the name %s", (name, message) => {
    expect(errorsOf({}, { name })).toEqual([
      expect.stringMatching(/^apps\/reader\/package\.json: obsidian\.name: /),
    ]);
    expect(errorsOf({}, { name })[0]).toContain(message);
  });

  it.each([
    ["Read PDFs in Obsidian.", 'the word "Obsidian"'],
    ["This plugin reads PDFs.", '"this plugin"'],
    ["A plugin that reads PDFs.", '"this plugin"'],
    ["Read it.", "at least 10 characters"],
    [`${"a".repeat(250)}.`, "at most 250 characters; it has 251"],
    ["Read your PDFs", "end the description"],
    ["ZotLit reads your PDFs.", "not with the plugin name"],
  ])("refuses the description %s", (description, message) => {
    expect(errorsOf({ description })).toEqual([
      expect.stringContaining(message),
    ]);
  });

  it("refuses a minAppVersion that is older than the obsidian types", () => {
    expect(errorsOf({}, { minAppVersion: "1.14.4" })).toEqual([]);
    expect(errorsOf({}, { minAppVersion: "1.14.3" })).toEqual([
      expect.stringContaining("obsidian.minAppVersion: write 1.14.4 or later"),
    ]);
  });
});
