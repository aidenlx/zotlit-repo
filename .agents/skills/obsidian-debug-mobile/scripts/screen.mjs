#!/usr/bin/env node
import { middleOf, readAndroidScreen } from "@zotlit/scripts/android-screen";
import { QUERY_ALL_WINDOWS } from "@zotlit/scripts/obsidian-windows";

import { adb, cli, EXIT_USAGE, fail, heldDevice, iosScreen, pageJson } from "./phone.mjs";

const EXIT_NO_MATCH = 3;

const { values, positionals } = cli({
  usage: "screen.mjs list | tap <name> [--nth <n>] [--hold <ms>] | tap --css <selector> [--nth <n>] [--hold <ms>]",
  options: { css: { type: "string" }, nth: { type: "string" }, hold: { type: "string", default: "60" } },
  positionals: [1, 2],
  help: `
Reads and touches what is on the screen of the held phone, as its user does. It
sees the native interface of Obsidian 1.16 (menus, buttons, tab bars), the
content of each page, and the dialogs of the system, all in one list. Run it
inside pnpm device-slot run --device pixel|iphone|ipad|emulator.

list         prints the name of each element on the screen, one on each line. On
             an iPhone or iPad, a screen with more than 240, such as a page of a
             PDF, gives the last 240 with the native interface, and
             the first 240 without it.
tap <name>   touches the centre of the element with exactly this name.

tap --css <selector>
             touches the centre of the element of a page that matches. Use it for
             each element of a page: it is faster, and it moves nothing. On an
             iPhone, the search by name moves the focus of the screen reader over
             the screen, and that scrolls the page.

--nth <n>    takes the n-th element of this name in the list, from 1. --nth=-1
             is the last one. With the native interface, that finds a notice
             or the bottom bar fast.
--hold <ms>  how long the finger stays down (default 60). 1300 is a long press.

A touch needs an iPhone with iOS 27 or later. On an older one and on an iPad,
list works, and tap() of eval.mjs clicks in the page.

  Android: uiautomator dump gives the elements, and adb shell input the touch.
  iPhone:  the accessibility inspector and the touch service of the developer
           mode. Each needs a phone that is unlocked, with its screen on.

Names are in the language of the phone. To read or change the state of Obsidian,
use eval.mjs.`,
  exits: {
    0: "the list, or the touch was sent",
    1: "a step failed, or the element of a page is under another one or outside the screen (the message says what to do)",
    [EXIT_NO_MATCH]: "no element matches, or more than one does and --nth is not given: nothing was touched",
  },
});

const [action, name] = positionals;
if (action !== "list" && action !== "tap") fail("the first argument is list or tap", EXIT_USAGE);
const { css } = values;
if (action === "tap" ? (name === undefined) === (css === undefined) : name !== undefined || css !== undefined) fail("tap takes a name or --css, and list takes none", EXIT_USAGE);
const nth = values.nth === undefined ? null : Number(values.nth);
if (nth !== null && !(Number.isInteger(nth) && nth !== 0)) fail("--nth takes a whole number from 1, or from -1 for the end", EXIT_USAGE);
const hold = Number(values.hold);
if (!(hold >= 0)) fail("--hold takes a number of milliseconds", EXIT_USAGE);

const device = await heldDevice();
const press = async (x, y) => {
  const at = [String(x), String(y)];
  await adb(device, ["shell", "input", "swipe", ...at, ...at, String(hold)]);
};

if (css !== undefined) await tapInPage();
else {
  const job = { do: action, name, nth, hold };
  const result = device.platform === "android" ? await androidScreen(job) : await iosScreen(device, job);
  const names = result.elements.map((each) => each.name).join("\n");
  if (result.cut) console.error("The screen has more elements than these: the rest is left out");
  if (action === "list") console.log(names);
  else if (result.box) console.log("touched " + name + " in " + JSON.stringify(result.box));
  else noMatch(result.matches, "the name " + JSON.stringify(name), ". On the screen:\n" + names);
}

function noMatch(matches, what, rest = "") {
  console.error(matches + " elements have " + what + (matches ? ": give --nth" : "") + rest);
  process.exitCode = EXIT_NO_MATCH;
}

async function tapInPage() {
  const found = await pageJson(device, "(" + placeInPage + ")(" + QUERY_ALL_WINDOWS + ", " + JSON.stringify({ css, nth }) + ")");
  if (!found.at) return noMatch(found.matches, "the selector " + css);
  if (found.over) fail("the centre of the element is outside the screen or under " + found.over);
  const [x, y] = found.at;
  if (device.platform === "android") await press(Math.round(x * found.ratio), Math.round(y * found.ratio));
  else await iosScreen(device, { do: "touch", at: [x / found.screen[0], y / found.screen[1]], hold });
  console.log("touched " + css + " at " + JSON.stringify(found.at.map(Math.round)));
}

function placeInPage(all, { css, nth }) {
  const matches = all(css).filter((each) => each.checkVisibility());
  const element = nth === null ? (matches.length === 1 ? matches[0] : undefined) : matches.at(nth > 0 ? nth - 1 : nth);
  if (!element) return JSON.stringify({ matches: matches.length });
  const page = element.ownerDocument;
  const view = page.defaultView;
  const box = element.getBoundingClientRect();
  const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
  const top = page.elementFromPoint(x, y);
  // The settings of an iPhone are a sheet at the bottom of the screen, and iOS reports no offset for it.
  const isIosSheet = document.body.hasClass("is-ios") && page === app.setting.modalEl.ownerDocument;
  return JSON.stringify({
    at: [x + view.screenX, y + view.screenY + (isIosSheet ? innerHeight - view.innerHeight : 0)],
    over: element.contains(top) ? null : (top?.outerHTML.slice(0, 120) ?? "nothing"),
    screen: [innerWidth, innerHeight],
    ratio: devicePixelRatio,
  });
}

async function androidScreen({ do: action, name, nth, hold }) {
  const elements = await readAndroidScreen((args) => adb(device, args));
  if (action === "list") return { elements };
  const matches = elements.filter((each) => each.name === name);
  const target = nth === null ? (matches.length === 1 ? matches[0] : undefined) : matches.at(nth > 0 ? nth - 1 : nth);
  if (!target) return { elements, matches: matches.length };
  const { x, y } = middleOf(target);
  await press(x, y);
  return { elements, matches: matches.length, box: target.box };
}
