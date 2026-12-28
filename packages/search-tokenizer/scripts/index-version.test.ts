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
    expect(
      pin,
      `The index outputs of fixtures/smoke.json (${INDEX_PARTS.join(", ")}) or VERSION changed. An index built with VERSION ${pin.version} keeps its tokens until a rebuild: if a release has this VERSION, raise it in src/lib.rs; if not, keep it. Then write the version and the sha256 ${sha256} into fixtures/index-version.json.`,
    ).toEqual({ version, sha256 });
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
