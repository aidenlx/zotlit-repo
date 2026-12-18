import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  noChainedTypeAssertions,
  noReportTextCast,
  noRetryDelayCast,
} from "./oxlint-plugin-types.ts";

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

const builder = "/repo/packages/notes/src/core/template/render-report.ts";
const cast = [{ messageId: "cast" }];

tester.run("no-report-text-cast", noReportTextCast, {
  valid: [
    { filename: builder, code: "const a = text as ReportText;" },
    { filename: builder, code: "const a = <ReportText>text;" },
    { filename: "/repo/src/view.ts", code: "const a = text as string;" },
    {
      filename: "/repo/src/view.ts",
      code: "const a: ReportText | undefined = fromHost(code);",
    },
  ],
  invalid: [
    {
      filename: "/repo/src/view.ts",
      code: "const a = title as ReportText;",
      errors: cast,
    },
    {
      filename: "/repo/src/view.ts",
      code: "const a = <ReportText>evidence.message;",
      errors: cast,
    },
    {
      filename: "/repo/packages/notes/src/core/template/render-report.test.ts",
      code: "const a = `Title: ${title}` as ReportText;",
      errors: cast,
    },
  ],
});

tester.run("no-retry-delay-cast", noRetryDelayCast, {
  valid: ["const delay: RetryDelay = retryDelayMs(ms);"],
  invalid: [
    {
      code: 'const { "retry": ms } = event; sleepForRetry(ms as RetryDelay);',
      errors: cast,
    },
    { code: "const delay = <Retry.RetryDelay>ms;", errors: cast },
    {
      code: 'import type { RetryDelay as Delay } from "@zotlit/shared/retry-delay"; const delay = ms as Delay | undefined;',
      errors: cast,
    },
  ],
});
