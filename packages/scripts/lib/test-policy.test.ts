import { join } from "node:path";
import type { OxlintConfig, OxlintOverride } from "oxlint";
import { describe, expect, it } from "vitest";

import baseConfig from "@zotlit/config/oxlint";
import { testRules } from "@zotlit/config/oxlint-test-rules";

import {
  testRuleConfigErrors,
  testRuleDirectiveError,
  testRuleEntries,
} from "./test-policy.ts";

const rule = "zotlit-tests/no-source-text";
const withOverride = (override: OxlintOverride): OxlintConfig => ({
  extends: [baseConfig],
  overrides: [override],
});

describe("testRuleConfigErrors", () => {
  it("accepts the entries of the table and the entries of other rules", () => {
    expect(
      testRuleConfigErrors({
        extends: [baseConfig],
        rules: { "no-eval": "off" },
        overrides: [
          ...testRules.pluginCode,
          { files: ["a.test.ts"], rules: { "zotlit-css/a": "off" } },
        ],
      }),
    ).toEqual([]);
  });

  it.each<[string, OxlintConfig]>([
    ["off", withOverride({ files: ["a.test.ts"], rules: { [rule]: "off" } })],
    [
      "an entry for fewer files",
      withOverride({ files: ["a.test.ts"], rules: { [rule]: "error" } }),
    ],
    [
      "a table entry with excluded files",
      withOverride({
        ...testRules.pluginCode[0]!,
        excludeFiles: ["a.test.ts"],
      }),
    ],
    [
      "off for the package",
      { extends: [baseConfig], rules: { [rule]: "off" } },
    ],
    [
      "off in a config that this one extends",
      { extends: [withOverride({ files: ["a"], rules: { [rule]: "off" } })] },
    ],
  ])("refuses %s", (_, config) => {
    expect(testRuleConfigErrors(config)).toEqual([
      expect.stringContaining("oxlint-test-rules.ts"),
    ]);
  });

  it("refuses a config without the test rules", () => {
    expect(testRuleConfigErrors({})).toEqual([
      expect.stringContaining("Extend the config"),
    ]);
  });

  it.each([
    [".", testRules.journeys, "zotlit-tests/no-eval-capture"],
    [
      "packages/notes",
      testRules.pluginCode,
      "zotlit-effect-tests/no-notice-mock",
    ],
  ])("asks the config of %s for its own entries", (folder, own, name) => {
    const required = testRuleEntries(join(import.meta.dirname, "../../.."));
    expect(
      testRuleConfigErrors({ extends: [baseConfig] }, required.get(folder)),
    ).toEqual([expect.stringContaining(name)]);
    expect(
      testRuleConfigErrors(
        { extends: [baseConfig], overrides: own },
        required.get(folder),
      ),
    ).toEqual([]);
  });
});

describe("testRuleDirectiveError", () => {
  it.each([
    " oxlint-disable-next-line no-eval -- zotlit-tests/no-source-text",
    " oxlint-disable-next-line no-eval - zotlit-tests/no-source-text",
    " oxlint-disable-line @typescript-eslint/no-explicit-any,max-params--why",
    " oxlint-disabled",
    " oxlint-enable",
    " The oxlint-disable comment",
  ])("accepts %j", (comment) => {
    expect(testRuleDirectiveError(comment)).toBeUndefined();
  });

  it.each([
    " oxlint-disable-next-line zotlit-tests/no-source-text -- why",
    " oxlint-disable-line no-eval, zotlit-effect-tests/service-stub",
    "\n eslint-disable\n zotlit-tests/no-class-assertion\n",
    " oxlint-disable-line no-eval -zotlit zotlit-tests/no-source-text",
    " oxlint-disable ,zotlit-tests/no-source-text--why",
    " oxlint-disable no-eval\x85zotlit-tests/no-source-text",
  ])("refuses the test rule in %j", (comment) => {
    expect(testRuleDirectiveError(comment)).toMatch(/turns off a test rule/);
  });

  it.each([
    "oxlint-disable",
    " oxlint-disable ",
    " oxlint-disable-next-line -- why",
    " oxlint-disable - legacy test ",
    " oxlint-disable-next-line - legacy -- test",
    " eslint-disable-line\t-\twhy",
    " oxlint-disable , ",
    " oxlint-disable , - why",
    " oxlint-disable --why",
    " oxlint-disable -",
    "\n oxlint-disable\n - why\n",
    " oxlint-disable\x85-\x85why",
  ])("refuses %j, which names no rule", (comment) => {
    expect(testRuleDirectiveError(comment)).toMatch(/names no rule/);
  });

  it("accepts a comment without a rule name only in a generated file", () => {
    const generated = (comment: string) =>
      testRuleDirectiveError(comment, { generated: true });
    expect(generated(" eslint-disable ")).toBeUndefined();
    expect(generated(" eslint-disable zotlit-tests/no-source-text")).toMatch(
      /turns off a test rule/,
    );
  });
});
