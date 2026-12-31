#!/usr/bin/env node
import { connect, NoMatch } from "./live.mjs";
import { cli, EXIT_USAGE, fail } from "./phone.mjs";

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

A touch goes only to Obsidian. It is refused while another app or a dialog of
Android is in front, and on a bar of the system: the message says which.

A touch needs iOS 27 or later. On an older one, list works, and tap() of eval.mjs
clicks in the page. For a drag, two fingers, a turned screen or some steps in a
row, write a script with live.mjs.

  Android: uiautomator dump gives the elements, and adb shell input the touch.
  iPhone:  the accessibility inspector and the touch service of the developer
           mode. Each needs a phone that is unlocked, with its screen on.

Names are in the language of the phone. To read or change the state of Obsidian,
use eval.mjs.`,
  exits: {
    0: "the list, or the touch was sent",
    1: "a step failed, the touch was refused, or the element of a page is under another one or outside the screen (the message says what to do)",
    [EXIT_NO_MATCH]: "no element matches, or more than one does and --nth is not given: nothing was touched",
  },
});

const [action, name] = positionals;
if (action !== "list" && action !== "tap") fail("the first argument is list or tap", EXIT_USAGE);
const { css } = values;
if (action === "tap" ? (name === undefined) === (css === undefined) : name !== undefined || css !== undefined) fail("tap takes a name or --css, and list takes none", EXIT_USAGE);
const nth = values.nth === undefined ? undefined : Number(values.nth);
if (nth !== undefined && !(Number.isInteger(nth) && nth !== 0)) fail("--nth takes a whole number from 1, or from -1 for the end", EXIT_USAGE);
const hold = Number(values.hold);
if (!(hold >= 0)) fail("--hold takes a number of milliseconds", EXIT_USAGE);

const phone = await connect();
try {
  if (action === "list") {
    const { elements, cut } = await phone.elements();
    if (cut) console.error("The screen has more elements than these: the rest is left out");
    console.log(elements.map((each) => each.name).join("\n"));
  } else {
    await phone.tap(css === undefined ? name : { css }, { hold, nth });
    console.log("touched " + (name ?? css));
  }
} catch (error) {
  if (!(error instanceof NoMatch)) throw error;
  console.error(error.message);
  process.exitCode = EXIT_NO_MATCH;
}
