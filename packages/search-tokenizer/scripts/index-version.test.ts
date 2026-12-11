import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import { readTokenizerVersion } from "./pack-pins.ts";
import { INDEX_PARTS } from "./smoke.ts";

const packageRoot = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(packageRoot, path), "utf8");

describe("the VERSION of the Search Tokenizer", () => {
  it("is the version that fixtures/index-version.json pins to the index outputs of fixtures/smoke.json", () => {
    const { expected } = JSON.parse(read("fixtures/smoke.json")) as {
      expected: Record<(typeof INDEX_PARTS)[number], unknown[]>;
    };
    const sha256 = createHash("sha256")
      .update(JSON.stringify(INDEX_PARTS.map((part) => [part, expected[part]])))
      .digest("hex");
    const version = readTokenizerVersion();
    const pin = JSON.parse(read("fixtures/index-version.json")) as {
      version: number;
      sha256: string;
    };
    const changed = pin.sha256 !== sha256;
    const target = Math.max(version, pin.version + (changed ? 1 : 0));
    const want = { version: target, sha256 };
    expect(
      { VERSION: version, ...pin },
      [
        changed
          ? `The index outputs of fixtures/smoke.json (${INDEX_PARTS.join(", ")}) changed, so an index built with VERSION ${pin.version} keeps other tokens and search misses items until a rebuild.`
          : "",
        version < target ? `Raise VERSION in src/lib.rs to ${target}.` : "",
        pin.version === want.version && pin.sha256 === want.sha256
          ? ""
          : `Write ${JSON.stringify(want)} into fixtures/index-version.json.`,
      ]
        .filter((line) => line !== "")
        .join(" "),
    ).toEqual({ VERSION: target, ...want });
  });

  it("covers each SQL function of the extension, so the smoke strings show each rule that an index stores", () => {
    const functions = [
      ...read("c/extension.c").matchAll(
        regex('sqlite3_create_function\\(db, "(\\w+)"', "gu"),
      ),
    ].map(([, name]) => name);
    const smoke = read("scripts/smoke.ts");
    expect(functions).toContain("zot_name");
    expect(
      functions.filter((name) => !smoke.includes(`${name}(`)),
      "Give each SQL function of c/extension.c smoke strings and an expected part in scripts/smoke.ts",
    ).toEqual([]);
  });
});
