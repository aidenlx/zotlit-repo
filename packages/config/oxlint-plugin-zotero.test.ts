import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { l10nArgsString } from "./oxlint-plugin-zotero.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
tester.run("l10n-args-string", l10nArgsString, {
  valid: [
    'context.setL10nArgs(l10nArgs("zotlit-menu-item-update", { count }));',
    "context.setL10nArgs(JSON.stringify({ count }));",
  ],
  invalid: [
    {
      code: "context.setL10nArgs({ count });",
      errors: [{ messageId: "object" }],
    },
    {
      code: "context.setL10nArgs(args);",
      errors: [{ messageId: "object" }],
    },
  ],
});
