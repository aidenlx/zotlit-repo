#!/usr/bin/env node
import { readFile } from "node:fs/promises";

import { QUERY_ALL_WINDOWS } from "@zotlit/scripts/obsidian-windows";

import { cli, evaluate, EXIT_USAGE, fail, heldDevice } from "./phone.mjs";

const EXIT_NO_ANSWER = 2;

const { values, positionals } = cli({
  usage: "eval.mjs <file|-> [--seconds <n>] [--env <NAME>]... [--secret <NAME>]...",
  options: {
    seconds: { type: "string", default: "120" },
    env: { type: "string", multiple: true, default: [] },
    secret: { type: "string", multiple: true, default: [] },
  },
  positionals: [1, 1],
  help: `
Evaluates one JavaScript expression in the Obsidian page of the held phone and
prints its settled value. Run it inside pnpm device-slot run --device pixel|iphone|ipad.
<file> holds the expression; - reads it from stdin. It can be of any size: the
inspector of the iPhone takes about 6 KB in one message, so a longer expression
goes to the page in parts.

The expression runs as (async (env, tap, all) => (<expression>))(…), so it can use
await. Put statements in an async arrow function and call it:
  (async () => { const name = app.vault.getName(); return name; })()

The expression can call tap(<element or CSS selector>): it sends pointerdown,
pointerup and click at the centre of the element, as a finger does, and returns
the element. Use it for each action that opens, focuses or moves a leaf:
Obsidian makes a leaf active on pointerdown, and element.click() sends no
pointerdown, so the file opens in the leaf that was active before.

The expression can call all(<CSS selector>): it returns the matches in the page
and in each window that the page opened. With the native interface of Obsidian
1.16, a phone shows the settings and the sidebars in windows of their own, so
document.querySelector does not find them. tap takes a selector the same way.

--seconds <n>     how long to wait for the value (default 120).
--env <NAME>      gives the page the value of the Mac's environment variable NAME
                  as env.NAME.
--secret <NAME>   the same as --env for a secret. The value goes to the phone
                  through a pipe, never through a file or an argument, and each
                  copy of it in the output is replaced by [NAME]. The script
                  refuses an expression that holds the value itself.

Example, with an invented value:
  DEMO_KEY=abc123 pnpm device-slot run --device pixel -- node .agents/skills/obsidian-debug-mobile/scripts/eval.mjs --secret DEMO_KEY - <<<'env.DEMO_KEY.length'`,
  exits: {
    0: "the value",
    1: "ERROR …: the expression threw, or Obsidian does not run (the message says what to do)",
    2: "no answer in time (TIMEOUT, NO ANSWER, NO PAGE)",
    3: "the page reloaded under the expression (iPhone)",
    4: "another evaluation holds the inspector of this iPhone (DEVICE BUSY)",
  },
});

const seconds = Number(values.seconds);
if (!(seconds > 0)) fail("--seconds takes a number of seconds", EXIT_USAGE);
const [source] = positionals;
const expression = source === "-" ? await new Response(process.stdin).text() : await readFile(source, "utf8");
const env = {};
for (const name of [...values.env, ...values.secret]) {
  const value = process.env[name];
  if (!value) fail(name + " is empty in this environment: set it in the command that runs eval.mjs", EXIT_USAGE);
  env[name] = value;
}
const secrets = values.secret.map((name) => [name, env[name]]);
for (const [name, value] of secrets)
  if (expression.includes(value)) fail("the expression holds the value of " + name + ": write env." + name + " in its place, and delete each file that holds the value", EXIT_USAGE);

const TAP = `(target) => {
  const element = typeof target === "string" ? all(target)[0] : target;
  if (!element) throw new Error("tap: no element for " + target);
  const view = element.ownerDocument.defaultView;
  const box = element.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, composed: true, view, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  const pointer = { ...at, pointerId: 1, pointerType: "touch", isPrimary: true };
  element.dispatchEvent(new view.PointerEvent("pointerdown", pointer));
  element.dispatchEvent(new view.PointerEvent("pointerup", pointer));
  element.dispatchEvent(new view.MouseEvent("click", at));
  return element;
}`;
const code = "((all) => (async (env, tap, all) => (" + expression.trim().replace(/;$/, "") + "\n))(" + JSON.stringify(env) + ", " + TAP + ", all))(" + QUERY_ALL_WINDOWS + ")";
const result = await evaluate(await heldDevice(), code, seconds);
const hide = (text) => secrets.reduce((out, [name, value]) => out.replaceAll(value, "[" + name + "]").replaceAll(JSON.stringify(value).slice(1, -1), "[" + name + "]"), text);
process.stdout.write(hide(result.stdout));
process.stderr.write(hide(result.stderr.split("\n").filter((line) => line.trim() && !line.includes(" INFO ")).join("\n")));
process.exitCode = /^TIMEOUT/m.test(result.stdout) ? EXIT_NO_ANSWER : result.code;
