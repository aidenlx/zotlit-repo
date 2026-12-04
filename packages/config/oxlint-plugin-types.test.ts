import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { noChainedTypeAssertions } from "./oxlint-plugin-types.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const chained = [{ messageId: "chained" }];

tester.run("no-chained-type-assertions", noChainedTypeAssertions, {
  valid: [
    "const a = value as Item;",
    "const a = <Item>value;",
    "const a = ['x', 'y'] as const;",
    "const a = { kind: 'x' } as const satisfies Shape;",
    "const a = (value as Item).name;",
    "const a = f(value as Item) as Other;",
    "const a = value satisfies Item;",
  ],
  invalid: [
    { code: "const a = value as unknown as Item;", errors: chained },
    { code: "const a = <Item>(<unknown>value);", errors: chained },
    { code: "const a = <Item>(value as unknown);", errors: chained },
    { code: "const a = (value as unknown) as Item;", errors: chained },
    { code: "const a = value as unknown as object as Item;", errors: chained },
    {
      code: "const a = [value as unknown as A, other as unknown as B];",
      errors: [{ messageId: "chained" }, { messageId: "chained" }],
    },
  ],
});
