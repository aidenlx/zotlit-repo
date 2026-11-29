import { describe, expect, it } from "vitest";

import { disabledTestRuleErrors } from "./test-policy.ts";

const config = (rules: string, before = "") =>
  `${before}export default { overrides: [{ files: ["a.test.ts"], rules: { ${rules} } }] };`;

describe("disabledTestRuleErrors", () => {
  it("keeps a test rule that the config holds at error or warn", () => {
    expect(
      disabledTestRuleErrors(
        "oxlint.config.ts",
        config(
          '"zotlit-tests/no-source-text": "error", "zotlit-tests/no-internal-mock": ["warn", {}], "zotlit-css/no-obsidian-class": "off"',
          '// "zotlit-tests/no-markup-assertion": "off"\n',
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    ['"zotlit-tests/no-source-text": "off"', ""],
    ['"zotlit-tests/no-class-assertion": "off"', ""],
    ['"zotlit-tests/no-eval-capture": "off"', ""],
    ['"zotlit-effect-tests/no-effect-run-in-test": "off"', ""],
    ['"zotlit-effect-tests/typed-fake": ["allow"]', ""],
    ["[`zotlit-tests/no-source-text`]: 0", ""],
    ['[RULE]: "off"', 'const RULE = "zotlit-tests/no-source-text";\n'],
    ['"zotlit-tests/no-source-text": severity', 'const severity = "off";\n'],
    ['"zotlit-tests/no-source-text": process.env.SEVERITY', ""],
  ])("reports %s", (rules, before) => {
    expect(
      disabledTestRuleErrors("oxlint.config.ts", config(rules, before)),
    ).toEqual([expect.stringMatching(/must stay enabled$/)]);
  });
});
