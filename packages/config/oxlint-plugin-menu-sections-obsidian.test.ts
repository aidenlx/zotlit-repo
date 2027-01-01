import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import { noLiteralMenuSection } from "./oxlint-plugin-menu-sections.ts";

RuleTester.describe = (name, fn) => {
  describe(name, fn);
};
RuleTester.it = (name, fn) => {
  it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

tester.run("no-literal-section", noLiteralMenuSection, {
  valid: [
    "item.setSection(MENU_SECTION.action)",
    "item.setSection(SECTION['ink-width'])",
    "item.setSection(options.section)",
    "item.setTitle('zotlit')",
  ],
  invalid: [
    {
      code: "item.setSection('zotlit')",
      errors: [{ messageId: "literal" }],
    },
    {
      code: "item.setTitle('Copy').setSection(`action`)",
      errors: [{ messageId: "literal" }],
    },
  ],
});
