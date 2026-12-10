import { describe, expect, it } from "vitest";

import {
  compareFormatVersion,
  compareReleasedEntries,
  latestReleaseTag,
  readFormatVersion,
} from "./format-versions.ts";

const entry = {
  name: "Fixture store",
  file: "store.ts",
  constant: "SCHEMA_VERSION",
};

describe("persisted format versions", () => {
  it.each([
    [1, 1, true],
    [2, 1, true],
    [3, 1, false],
    [1, null, true],
    [2, null, false],
    [0, null, false],
    [null, 1, false],
    [1, 2, true],
  ])("compares HEAD %s with release %s", (head, released, allowed) => {
    const source = (value: number | null) =>
      value === null
        ? "export const OTHER = 7;"
        : `const SCHEMA_VERSION = ${value};`;
    const error = compareFormatVersion(
      entry,
      readFormatVersion(source(head), entry.constant),
      readFormatVersion(source(released), entry.constant),
    );
    expect(error === null).toBe(allowed);
  });

  it("reports the constant, both values and the release rule", () => {
    const error = compareFormatVersion(entry, 3, 1);
    expect(error).toContain("SCHEMA_VERSION (store.ts): HEAD=3, release=1");
    expect(error).toContain(
      "One bump per release; a version that has not shipped stays where it is",
    );
    expect(compareFormatVersion(entry, 2, null)).toContain("release=absent");
  });

  it("reads exported and typed constants", () => {
    expect(
      readFormatVersion(
        "export const SCHEMA_VERSION: number =\n  12;",
        entry.constant,
      ),
    ).toBe(12);
    expect(
      readFormatVersion(
        "// const SCHEMA_VERSION = 99;\nconst OTHER_SCHEMA_VERSION = 3;",
        entry.constant,
      ),
    ).toBeNull();
  });

  it("reads the declaration and skips the text of comments and strings", () => {
    expect(
      readFormatVersion(
        "/*\nconst SCHEMA_VERSION = 1;\n*/\nconst SCHEMA_VERSION = 2;",
        entry.constant,
      ),
    ).toBe(2);
    expect(
      readFormatVersion(
        "const doc = `\nconst SCHEMA_VERSION = 9;\n`;\nexport const SCHEMA_VERSION = 3;",
        entry.constant,
      ),
    ).toBe(3);
    expect(
      readFormatVersion(
        "export const OTHER = 1,\n  SCHEMA_VERSION = 5;",
        entry.constant,
      ),
    ).toBe(5);
    expect(
      readFormatVersion(
        "const version = 6;\nexport { version as SCHEMA_VERSION };",
        entry.constant,
      ),
    ).toBe(6);
  });

  it.each(["1 + 1", "1.5", "Number('1')", "9007199254740992"])(
    "rejects an unsupported initializer: %s",
    (value) => {
      expect(() =>
        readFormatVersion(`const SCHEMA_VERSION = ${value};`, entry.constant),
      ).toThrow("decimal integer literal");
    },
  );

  it("orders releases by semantic version and excludes non-version tags", () => {
    expect(
      latestReleaseTag([
        "res-9.0.0",
        "zt-9.0.0",
        "zotero-release",
        "2.2.0-beta.9",
        "2.2.0-beta.10",
        "2.1.9",
      ]),
    ).toBe("2.2.0-beta.10");
    expect(latestReleaseTag(["2.2.0-beta.10", "2.2.0", "2.1.9"])).toBe("2.2.0");
  });

  it("explains how to obtain a missing baseline", () => {
    expect(() => latestReleaseTag(["res-2.2.0", "zt-2.2.0"])).toThrow(
      "git fetch origin --tags",
    );
  });
});

describe("entries that a release wrote", () => {
  const fixture = { name: "Saved records", file: "records.released.json" };
  const json = (...items: unknown[]) => JSON.stringify(items);

  it("accepts a file with no released baseline and a new entry", () => {
    expect(compareReleasedEntries(fixture, json({ a: 1 }), null)).toBeNull();
    expect(
      compareReleasedEntries(fixture, json({ a: 1 }, { b: 2 }), json({ a: 1 })),
    ).toBeNull();
  });

  it("reads an entry whose keys only changed their order as the same", () => {
    expect(
      compareReleasedEntries(
        fixture,
        json({ b: { d: 2, c: 1 }, a: 1 }),
        json({ a: 1, b: { c: 1, d: 2 } }),
      ),
    ).toBeNull();
  });

  it("refuses a released entry that HEAD changed or removed", () => {
    expect(
      compareReleasedEntries(fixture, json({ a: 2 }), json({ a: 1 })),
    ).toContain('{"a":1}');
    expect(compareReleasedEntries(fixture, null, json({ a: 1 }))).toContain(
      "leave it as it is",
    );
  });
});
