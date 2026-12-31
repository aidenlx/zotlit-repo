import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import effectTests from "./oxlint-plugin-effect-tests.ts";
import tests from "./oxlint-plugin-tests.ts";
import { HELD_REPORTS, testRules } from "./oxlint-test-rules.ts";

it("runs each rule of the test plugins", () => {
  const listed = Object.values(testRules)
    .flat()
    .flatMap(({ rules }) => Object.keys(rules ?? {}));
  const exported = [effectTests, tests].flatMap(({ meta, rules }) =>
    Object.keys(rules).map((rule) => `${meta.name}/${rule}`),
  );
  assert.deepEqual(
    exported.filter((rule) => !listed.includes(rule)),
    [],
    "Add the rule to testRules in packages/config/oxlint-test-rules.ts.",
  );
});

it("holds reports only for files that exist", () => {
  const root = join(import.meta.dirname, "../..");
  assert.deepEqual(
    Object.values(HELD_REPORTS)
      .flatMap((files) => Object.keys(files))
      .filter((file) => !existsSync(join(root, file))),
    [],
    "Take the file out of HELD_REPORTS in packages/config/oxlint-test-rules.ts.",
  );
});
