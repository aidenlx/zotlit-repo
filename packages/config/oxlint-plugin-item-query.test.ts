import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { noDatasetBranch } from "./oxlint-plugin-item-query.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
tester.run("no-dataset-branch", noDatasetBranch, {
  valid: [
    "const recent = run.dataset.recentRows === true;",
    'const engine = { id: "items", recentRows: true };',
    'lowerIndexedKeySelection(node, "items", library);',
    'if (node.name === "contains") read();',
  ],
  invalid: [
    {
      code: 'const recent = run.dataset.id === "items";',
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'if ("annotations" !== dataset) read();',
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'switch (dataset.id) { case "attachments": read(); }',
      errors: [{ messageId: "branch" }],
    },
  ],
});
