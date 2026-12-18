import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  noChainedTypeAssertions,
  noRawRetryHeader,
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

const consumer = join(import.meta.dirname, "__fixtures__/retry/consumer.ts");

tester.run("no-retry-delay-cast", noRetryDelayCast, {
  valid: [
    "const delay: RetryDelay = retryDelayMs(ms);",
    "type Delay = number; const d = ms as Delay;",
    "type Delay = RetryDelay; function f() { type Delay = number; return ms as Delay; }",
    {
      filename: consumer,
      code: 'import type { Duration } from "./delays.ts"; const d = ms as Duration;',
    },
  ],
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
    {
      filename: consumer,
      code: 'import type { OptionalWait } from "./delays.ts"; const d = ms as OptionalWait;',
      errors: cast,
    },
    { code: "type Delay = RetryDelay; pause(ms as Delay);", errors: cast },
    {
      code: "const d = <Wait>ms; type Wait = Delay | undefined; type Delay = RetryDelay;",
      errors: cast,
    },
    {
      code: 'import type { RetryDelay as D } from "@zotlit/shared/retry-delay"; type Wait = D; const d = ms as Wait;',
      errors: cast,
    },
    {
      filename: consumer,
      code: 'import type { Wait as Delay } from "./delays.ts"; const d = ms as Delay;',
      errors: cast,
    },
    {
      filename: consumer,
      code: 'import type * as Time from "./delays.ts"; const d = ms as Time.Wait;',
      errors: cast,
    },
  ],
});

const raw = [{ messageId: "raw" }];

tester.run("no-raw-retry-header", noRawRetryHeader, {
  valid: [
    {
      filename: "/repo/packages/shared/src/retry-delay.ts",
      code: 'headers["retry-after"]; headers.backoff;',
    },
    'response.headers.get("content-type"); headers["last-modified-version"];',
    'headers.set("Retry-After", "0"); const headers = { Backoff: "0" };',
    "const { retryAfterMs, backoffMs } = response;",
  ],
  invalid: [
    {
      code: 'const { "retry-after": seconds } = response.headers;',
      errors: raw,
    },
    {
      code: 'const key = "retry-" + "after"; const seconds = response.headers[key];',
      errors: raw,
    },
    {
      code: 'const key = "Backoff" as const; const { [key]: seconds } = headers;',
      errors: raw,
    },
    { code: 'response.headers.get("ReTrY-AfTeR");', errors: raw },
    { code: 'headers["get"](`BACKOFF`);', errors: raw },
    { code: 'const h = response.headers; h["BackOff"];', errors: raw },
    { code: "Effect.sleep(Number(response.headers.backoff));", errors: raw },
  ],
});
