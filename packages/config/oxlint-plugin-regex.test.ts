import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { untypedNamedGroup } from "./oxlint-plugin-regex.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const namedGroup = [{ messageId: "namedGroup" }];

tester.run("untyped-named-group", untypedNamedGroup, {
  valid: [
    "const word = /(\\w+)-(\\d+)/;",
    "const after = /(?<=\\$)\\d+/;",
    "const before = /(?<!\\\\)\\d+/;",
    "const literal = /\\(\\?<name>\\)/;",
    "const klass = /[(?<name>)]/;",
    'const plain = new RegExp("(a)|(b)", "g");',
    "const dynamic = new RegExp(source);",
    'const typed = regex("(?<key>[a-z]+)=(?<value>.*)");',
    'const words = "(?<name>x)".split("");',
  ],
  invalid: [
    { code: "const pair = /(?<key>[^=]+)=(?<value>.*)/u;", errors: namedGroup },
    {
      code: "const scope = /(?<scope>\\w+)\\.run\\(\\k<scope>\\)/;",
      errors: namedGroup,
    },
    {
      code: 'const token = new RegExp("(?<name>[a-z]+):", "gi");',
      errors: namedGroup,
    },
    {
      code: 'const token = new RegExp(`(?:^|\\\\s)(?<name>${names.join("|")}):`, "gi");',
      errors: namedGroup,
    },
    { code: 'const call = RegExp("(?<id>\\\\d+)");', errors: namedGroup },
  ],
});
