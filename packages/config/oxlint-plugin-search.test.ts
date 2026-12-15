import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { noLowercaseMatch } from "./oxlint-plugin-search.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const lowered = [{ messageId: "lowercaseMatch" }];

tester.run("no-lowercase-match", noLowercaseMatch, {
  valid: [
    'const pdf = ext.toLowerCase() === "pdf";',
    'const md = path.toLowerCase().endsWith(".md");',
    "const empty = name.toLowerCase() !== ``;",
    'const image = ["png", "jpg"].includes(ext.toLowerCase());',
    'const PDF = "pdf"; const pdf = ext.toLowerCase() === PDF;',
    'const TYPES = ["png", "jpg"]; const image = TYPES.includes(ext.toLowerCase());',
    "const found = searchFold(title).includes(searchFold(query));",
    "const key = name.toLowerCase(); map.set(key, value);",
    "const same = a === b;",
    "const found = title.includes(query);",
    "let key = name.toLowerCase(); key = other; const same = key === other;",
    "const lower = text[1] === text[1]?.toLowerCase();",
    "const lower = char.toLowerCase() === char;",
  ],
  invalid: [
    {
      code: "const found = title.toLowerCase().includes(query);",
      errors: lowered,
    },
    {
      code: "const found = title.includes(query.toLowerCase());",
      errors: lowered,
    },
    {
      code: "const at = title.toLocaleLowerCase().indexOf(needle);",
      errors: lowered,
    },
    {
      code: "const at = title.toLowerCase().lastIndexOf(needle);",
      errors: lowered,
    },
    {
      code: "const head = name.toLowerCase().startsWith(prefix);",
      errors: lowered,
    },
    {
      code: "const tail = name.toLowerCase().endsWith(suffix);",
      errors: lowered,
    },
    {
      code: "const same = a.toLowerCase() === b.toLowerCase();",
      errors: lowered,
    },
    { code: "const other = a.toLowerCase() != b;", errors: lowered },
    { code: "const same = b == a.toLowerCase();", errors: lowered },
    { code: "const other = a.toLowerCase() !== b;", errors: lowered },
    {
      code: "const needle = query.trim().toLowerCase(); const hits = rows.filter((row) => row.title.includes(needle));",
      errors: lowered,
    },
    {
      code: "const needle = query.toLowerCase().trim(); const hit = title.startsWith(needle);",
      errors: lowered,
    },
    {
      code: 'const text = row.title?.toLowerCase() ?? ""; const hit = text.includes(query);',
      errors: lowered,
    },
    {
      code: "const hit = row.title?.toLowerCase().includes(query);",
      errors: lowered,
    },
  ],
});
