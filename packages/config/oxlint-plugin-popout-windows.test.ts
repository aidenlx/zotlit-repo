import { join } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  noObsidianGlobalAtLoad,
  noObsidianSleep,
  noTimerYield,
} from "./oxlint-plugin-popout-windows.ts";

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

const inPackage = (path: string) => join(import.meta.dirname, "..", path);
const kernel = inPackage("plugin-kernel/src/probe.ts");
const core = inPackage("annotations/src/core/probe.ts");
const worker = inPackage("shared/src/probe.ts");
const atLoad = (name: string, zone: "host-free" | "Worker") => ({
  messageId: "atLoad",
  data: {
    name,
    zone,
    runsIn:
      zone === "Worker"
        ? "a Web Worker on each host"
        : "a renderer on each host",
  },
});

tester.run("no-obsidian-global-at-load", noObsidianGlobalAtLoad, {
  valid: [
    {
      code: "export function panel() { return createDiv(); }",
      filename: kernel,
    },
    {
      code: "export const later = () => activeDocument.body;",
      filename: core,
    },
    {
      code: "export class Box { el = createEl('div'); }",
      filename: core,
    },
    { code: "const activeWindow = self; activeWindow.x;", filename: kernel },
    {
      code: "export const el = createDiv();",
      filename: inPackage("obsidian-kit/src/probe.ts"),
    },
    {
      code: "export const el = createDiv();",
      filename: inPackage("annotations/src/obsidian/probe.ts"),
    },
    {
      code: "export const el = createDiv();",
      filename: inPackage("annotations/src/core/probe.test.ts"),
    },
  ],
  invalid: [
    {
      code: "export const doc = activeDocument;",
      filename: kernel,
      errors: [atLoad("activeDocument", "host-free")],
    },
    {
      code: "const panel = createDiv({ cls: 'zt-panel' });\nexport { panel };",
      filename: core,
      errors: [atLoad("createDiv", "host-free")],
    },
    {
      code: "export const win = window.activeWindow;",
      filename: core,
      errors: [atLoad("activeWindow", "host-free")],
    },
    {
      code: "export class Box { static el = createEl('div'); }",
      filename: kernel,
      errors: [atLoad("createEl", "host-free")],
    },
    {
      code: "export const frame = (() => nextFrame())();",
      filename: worker,
      errors: [atLoad("nextFrame", "Worker")],
    },
  ],
});

const sleep = { messageId: "sleep" };

tester.run("no-obsidian-sleep", noObsidianSleep, {
  valid: [
    { code: 'import { delay } from "@zotlit/shared/async"; await delay(10);' },
    { code: "const sleep = (ms) => delay(ms); await sleep(10);" },
    { code: "function wait(window) { return window.sleep(10); }" },
    { code: "await clock.sleep(10); const { sleep } = clock;" },
    { code: "activeWindow.setTimeout(done, 10);" },
    { code: "const win = makeClock(); await win.sleep(10);" },
  ],
  invalid: [
    { code: "await sleep(10);", errors: [sleep] },
    { code: "await activeWindow.sleep(10);", errors: [sleep] },
    { code: 'await window["sleep"](10);', errors: [sleep] },
    {
      code: "await self.sleep(10); await globalThis.sleep(10);",
      errors: [sleep, sleep],
    },
    { code: "const wait = sleep;", errors: [sleep] },
    { code: "const { sleep } = globalThis;", errors: [sleep] },
    {
      code: "await globalThis.sleep(10); const { sleep } = globalThis;",
      languageOptions: { globals: { globalThis: "readonly" } },
      errors: [sleep, sleep],
    },
    {
      code: "await el.win.sleep(10); await activeDocument.win.sleep(10);",
      errors: [sleep, sleep],
    },
    {
      code: "await window.activeWindow.sleep(10); await activeDocument.defaultView?.sleep(10);",
      errors: [sleep, sleep],
    },
  ],
});
