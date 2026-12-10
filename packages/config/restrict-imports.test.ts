import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadOxlintConfig, oxlintConfigFiles } from "./oxlint-configs.ts";
import baseConfig, {
  baseImports,
  datePattern,
  fileSystemAdapterPath,
  zustandPattern,
} from "./oxlint.base.ts";
import {
  importRestrictionErrors,
  restrictImports,
} from "./restrict-imports.ts";

describe("each Oxlint config keeps the import restrictions it replaces", () => {
  for (const file of oxlintConfigFiles)
    it(file, async () => {
      const config = await loadOxlintConfig(file);
      assert.deepEqual(importRestrictionErrors(config, baseImports), []);
    });
});

const extra = { name: "extra" };
const extraImports = restrictImports(baseImports, { add: [extra] });
const entry = (imports: unknown) => ({
  "no-restricted-imports": ["error", imports],
});
const errorsOf = (config: object) =>
  importRestrictionErrors(config, baseImports).join("\n");

describe("importRestrictionErrors", () => {
  it("accepts an added restriction and a lifted one that has its name in allow", () => {
    const allowed = restrictImports(extraImports, {
      allow: [extra, fileSystemAdapterPath],
    });
    assert.equal(
      errorsOf({
        extends: [baseConfig],
        rules: entry(extraImports),
        overrides: [{ files: ["a.ts"], rules: entry(allowed) }],
      }),
      "",
    );
  });

  for (const [name, rules] of [
    ["a raw list", entry({ patterns: [datePattern] })],
    ["a spread of a built list", entry({ ...baseImports, patterns: [] })],
    ["off", { "no-restricted-imports": "off" }],
    [
      "the eslint/ name of the rule",
      { "eslint/no-restricted-imports": ["error", { paths: [extra] }] },
    ],
  ] as const)
    it(`refuses ${name}`, () => {
      assert.match(
        errorsOf({
          extends: [baseConfig],
          overrides: [{ files: ["a.ts"], rules }],
        }),
        /override of a\.ts: .*restrictImports/u,
      );
    });

  it("refuses an override that starts from a shorter list than the package", () => {
    assert.match(
      errorsOf({
        extends: [baseConfig],
        rules: entry(extraImports),
        overrides: [{ files: ["a.ts"], rules: entry(baseImports) }],
      }),
      /override of a\.ts: .*drops extra\./u,
    );
  });

  it("refuses a config that does not start from the base list", () => {
    assert.match(errorsOf({}), /Extend the config/u);
    const alone = restrictImports(
      { patterns: [zustandPattern], paths: [] },
      { add: [extra] },
    );
    assert.match(errorsOf({ rules: entry(alone) }), /drops .*date-fns/u);
  });
});
