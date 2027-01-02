import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import type { ModuleBinding } from "./format-versions.ts";
import {
  compareFormatVersion,
  compareReleasedEntries,
  formatVersions,
  latestReleaseTag,
  moduleBindings,
  officialTags,
  otherVersions,
  readFormatVersion,
  readVersionOf,
} from "./format-versions.ts";

const root = join(import.meta.dirname, "../../..");

const tsFile = regex("\\.[cm]?tsx?$");

function numericVersions(): string[] {
  const versionName = regex("(?:^|_)(?:VERSION|REVISION|COMPAT)$");
  const support = regex(
    "(?:^|/)(?:__fixtures__|__mocks__)/|\\.(?:test|bench)\\.[cm]?tsx?$|\\.d\\.[cm]?ts$",
  );
  return ["apps", "packages"].flatMap((group) =>
    readdirSync(join(root, group)).flatMap((name) => {
      const src = join(root, group, name, "src");
      let files: string[];
      try {
        files = readdirSync(src, { recursive: true, encoding: "utf8" });
      } catch {
        return [];
      }
      return files
        .filter((file) => tsFile.test(file) && !support.test(file))
        .flatMap((file) => {
          const path = `${group}/${name}/src/${file}`;
          const source = readFileSync(join(root, path), "utf8");
          if (!regex("VERSION|REVISION|COMPAT").test(source)) return [];
          const bindings = moduleBindings(source, path);
          return bindings
            .filter(
              ({ name: constant, init }) =>
                versionName.test(constant) &&
                isVersionValue(valueOf(init, bindings)),
            )
            .map(({ name: constant }) => `${path} ${constant}`);
        });
    }),
  );
}

/** The initializer without `as`, `satisfies`, `!` and parentheses, and through a local alias. */
function valueOf(
  init: ModuleBinding["init"],
  bindings: readonly ModuleBinding[],
  seen = new Set<string>(),
): ModuleBinding["init"] {
  let value = init;
  while (
    value?.type === "TSAsExpression" ||
    value?.type === "TSSatisfiesExpression" ||
    value?.type === "TSNonNullExpression" ||
    value?.type === "TSTypeAssertion" ||
    value?.type === "ParenthesizedExpression"
  )
    value = value.expression;
  if (value?.type !== "Identifier" || seen.has(value.name)) return value;
  const local = bindings.find(({ name }) => name === value.name);
  if (!local) return value;
  seen.add(value.name);
  return valueOf(local.init, bindings, seen);
}

/** A number, or a value that comes from another module or file; not a string, a pattern, a table or a function. */
function isVersionValue(value: ModuleBinding["init"]): boolean {
  if (value === null) return false;
  if (value.type === "Literal") return typeof value.value === "number";
  return ![
    "TemplateLiteral",
    "ObjectExpression",
    "ArrayExpression",
    "ArrowFunctionExpression",
    "FunctionExpression",
    "ClassExpression",
  ].includes(value.type);
}

it("lists each numeric version constant of a src folder as a persisted format or as another contract", () => {
  const listed = [
    ...formatVersions.filter(
      ({ file, field }) => tsFile.test(file) && field === undefined,
    ),
    ...otherVersions,
  ].map(({ file, constant }) => `${file} ${constant}`);
  const found = numericVersions();
  expect(
    found.filter((entry) => !listed.includes(entry)),
    "Register a ZotLit-owned persisted format in formatVersions of packages/scripts/lib/format-versions.ts at version 1. List a version that another contract sets (an upstream pin, a CLI or wire contract, a Zotero minimum) in otherVersions with that contract.",
  ).toEqual([]);
  expect(
    listed.filter((entry) => !found.includes(entry)),
    "Remove the entry of a version constant that no longer exists, or give its new file and name.",
  ).toEqual([]);
});

const entry = {
  name: "Fixture store",
  file: "store.ts",
  constant: "SCHEMA_VERSION",
};

describe("persisted format versions", () => {
  it.each([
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

  it("allows an unreleased field of an object constant at its own first value", () => {
    const api = {
      name: "Fixture API",
      file: "connect.ts",
      constant: "API",
      field: "minor",
      firstValue: 0,
    };
    const head = readVersionOf(
      api,
      "export const API = { major: 1, minor: 0 } as const;",
    );
    expect(compareFormatVersion(api, head, null)).toBeNull();
  });

  it("reads the constant of a Rust file", () => {
    expect(
      readVersionOf(
        { file: "lib.rs", constant: "VERSION" },
        "// pub const VERSION: u32 = 9;\npub const OTHER: u32 = 7;\npub const VERSION: u32 = 4;\n",
      ),
    ).toBe(4);
  });

  it("lets no pre-release raise a format version", () => {
    expect(
      latestReleaseTag(officialTags(["2.3.0-beta.1", "2.2.4", "zt-9.0.0"])),
    ).toBe("2.2.4");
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

  it.each(["1 + 1", "1.5", "9007199254740992"])(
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
    expect(
      latestReleaseTag(["9.0.0", "zt-2.2.0-beta.10", "zt-2.2.0"], "zt-"),
    ).toBe("zt-2.2.0");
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
