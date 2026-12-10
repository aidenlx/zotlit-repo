import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  arkregexImport,
  asSource,
  captureGroup,
  dynamicPattern,
} from "./oxlint-plugin-regex.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const captured = [{ messageId: "captureGroup" }];
const dynamic = [{ messageId: "dynamicPattern" }];
const imported = [{ messageId: "arkregexImport" }];
const asError = [{ messageId: "asSource" }];

tester.run("capture-group", captureGroup, {
  valid: [
    "const word = /(?:\\w+)-\\d+/;",
    "const after = /(?<=\\$)\\d+/;",
    "const before = /(?<!\\\\)\\d+/;",
    "const literal = /\\(\\?<name>\\)/;",
    "const escaped = /\\(\\d+\\)/;",
    "const klass = /[(?<name>)]/;",
    "const ahead = /^\\d+(?=px$)/;",
    'const plain = new RegExp("(?:a)|b", "g");',
    'const typed = regex("(?<key>[a-z]+)=(?<value>.*)");',
    'const positional = regex("^#?(\\\\d+)$");',
    'const words = "(?<name>x)".split("");',
    'class RegExp { constructor(_: string) {} } const local = new RegExp("(a)");',
  ],
  invalid: [
    { code: "const pair = /(?<key>[^=]+)=(?<value>.*)/u;", errors: captured },
    { code: "const word = /(\\w+)-(\\d+)/;", errors: captured },
    {
      code: "const scope = /(?<scope>\\w+)\\.run\\(\\k<scope>\\)/;",
      errors: captured,
    },
    {
      code: 'const html = text.replaceAll(/(<\\/p>)/g, "$1\\n");',
      errors: captured,
    },
    { code: "const parts = text.split(/(,)/);", errors: captured },
    {
      code: 'const token = new RegExp("(?<name>[a-z]+):", "gi");',
      errors: captured,
    },
    { code: 'const call = RegExp("(\\\\d+)");', errors: captured },
    { code: "const call = RegExp(`(\\\\d+)`);", errors: captured },
  ],
});

tester.run("dynamic-pattern", dynamicPattern, {
  valid: [
    'const plain = new RegExp("(a)|(b)", "g");',
    "const template = new RegExp(`^a$`);",
    "const copy = new RegExp(/a/g);",
    'const built = regex(`^${RegExp.escape(text)}$`, "i");',
    'const user = dynamicRegExp("a pattern that the user wrote", source);',
    "class RegExp { constructor(_: string) {} } const local = new RegExp(source);",
    "function build(RegExp: new (s: string) => object) { return new RegExp(source); }",
  ],
  invalid: [
    { code: "const user = new RegExp(source);", errors: dynamic },
    { code: 'const flagged = new RegExp("a", flags);', errors: dynamic },
    {
      code: "const exact = new RegExp(`^${RegExp.escape(text)}$`);",
      errors: dynamic,
    },
    { code: 'const call = RegExp(names.join("|"), "g");', errors: dynamic },
    { code: 'const copy = new RegExp(PATTERN, "g");', errors: dynamic },
  ],
});

tester.run("arkregex-import", arkregexImport, {
  valid: [
    'import { regex } from "@zotlit/config/regex";',
    'import { dynamicRegExp } from "@zotlit/config/regex";',
    'import { regexp } from "arkregexp";',
  ],
  invalid: [
    { code: 'import { regex } from "arkregex";', errors: imported },
    {
      code: 'import type { Regex } from "arkregex/internal/regex.ts";',
      errors: imported,
    },
    { code: 'export { regex } from "arkregex";', errors: imported },
    { code: 'const module = await import("arkregex");', errors: imported },
  ],
});

tester.run("as-source", asSource, {
  valid: [
    'const year = regex.as<string, { captures: [string] }>("^([0-9]{4})$");',
    'const era = regex.as(`^(?:${CE_MARKER})\\s*([0-9]{1,4})$`, "i");',
    "const exact = regex.as(`^${RegExp.escape(text)}$`);",
    'const other = pattern.as("(a)" + text);',
  ],
  invalid: [
    { code: "const user = regex.as(source);", errors: asError },
    {
      code: 'const months = regex.as(`(${names.join("|")})`, "i");',
      errors: asError,
    },
    { code: 'const joined = regex.as("^(" + text + ")$");', errors: asError },
    { code: "const raw = regex.as(String.raw`(\\w+)`);", errors: asError },
  ],
});
