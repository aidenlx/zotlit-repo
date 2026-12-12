import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { noTimerYield } from "./oxlint-plugin-popout-windows.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

const timerYield = [{ messageId: "timerYield" }];

tester.run("no-timer-yield", noTimerYield, {
  valid: [
    "await yieldToMain();",
    "win.setTimeout(retry, 250);",
    "activeWindow.setTimeout(flush, DEBOUNCE_MS);",
    "const WAIT_MS = 50; win.setTimeout(done, WAIT_MS);",
    "await delay(1000);",
    "const later = (win: Window, ms = 50) => win.setTimeout(next, ms);",
    "const later = (win: Window, ms: number) => win.setTimeout(next, ms);",
    "Effect.yieldNow;",
    "const scheduler = new ItemQueryScheduler(); scheduler.shouldYield(fiber);",
  ],
  invalid: [
    { code: "await new Promise((r) => setTimeout(r, 0));", errors: timerYield },
    { code: "await new Promise((r) => setTimeout(r));", errors: timerYield },
    {
      code: "await new Promise((r) => activeWindow.setTimeout(r, 0));",
      errors: timerYield,
    },
    { code: "el.win.setTimeout(next);", errors: timerYield },
    { code: "globalThis.setTimeout(next, -0);", errors: timerYield },
    { code: "win.setTimeout(next, +0);", errors: timerYield },
    { code: "win.setTimeout(next, undefined);", errors: timerYield },
    {
      code: "const later = (win: Window, ms = 0) => new Promise((r) => win.setTimeout(r, ms));",
      errors: timerYield,
    },
    {
      code: "function later(win: Window, { ms = 0 } = {}) { return win.setTimeout(next, ms); }",
      errors: timerYield,
    },
    {
      code: "const YIELD_MS = 0; const tick = () => new Promise((r) => win.setTimeout(r, YIELD_MS));",
      errors: timerYield,
    },
    { code: "await delay(0);", errors: timerYield },
    { code: "await sleep(0);", errors: timerYield },
    { code: "await scheduler.yield();", errors: timerYield },
    { code: "await window.scheduler.yield();", errors: timerYield },
    { code: 'await scheduler["yield"]();', errors: timerYield },
    {
      code: "const { yield: pause } = globalThis.scheduler; await pause();",
      errors: timerYield,
    },
  ],
});
