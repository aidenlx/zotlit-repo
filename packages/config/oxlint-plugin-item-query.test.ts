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
    "const empty = ITEMS.names.length === 0;",
    "const ids = [ITEMS, ATTACHMENTS, ANNOTATIONS].map((dataset) => dataset.id);",
    'const prefixes = [["item.", "items"]].map(([prefix]) => prefix);',
    'const offered = ["title", "date"].includes(field);',
    "const fact = RECENT_ROWS[dataset.id];",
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
    {
      code: "const items = dataset.id === ITEMS.id;",
      errors: [{ messageId: "branch" }],
    },
    {
      code: "if (run.dataset !== ITEM_ENGINE) read();",
      errors: [{ messageId: "branch" }],
    },
    {
      code: "switch (dataset) { case ANNOTATIONS: read(); }",
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'const parent = ["items", "attachments"].includes(id);',
      errors: [{ messageId: "branch" }],
    },
    {
      code: "const child = [ATTACHMENTS, ANNOTATIONS].includes(dataset);",
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'const rows = new Set(["items"]).has(dataset.id);',
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'const at = ["annotations"].indexOf(id);',
      errors: [{ messageId: "branch" }],
    },
  ],
});
