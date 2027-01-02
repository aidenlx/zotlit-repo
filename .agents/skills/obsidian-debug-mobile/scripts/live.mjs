import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { middleOf, readAndroidScreen } from "@zotlit/scripts/android-screen";
import { fillScreen, putBackWindows, sizeWindow, topLeft, withWindowsFound } from "@zotlit/scripts/ipad-window";
import { QUERY_ALL_WINDOWS } from "@zotlit/scripts/obsidian-windows";
import { moves, refusal, sendToObsidian, unseenTouch } from "@zotlit/scripts/system-zones";

import { putBuild } from "./builds.mjs";
import { adb, askIos, folderOfOpenVault, heldDevice, pageJson, putFiles, readSystemScreen, relaunch, sleep, vaultPath } from "./phone.mjs";
import { makeTestVault, removeTestVault, TEST_VAULT } from "./test-vault.mjs";

const PAGE_SCREEN = "JSON.stringify({ angle: window.orientation, width: innerWidth, height: innerHeight, sides: [screen.width, screen.height].sort((a, b) => a - b), ratio: devicePixelRatio })";
const SETTLE_MS = 2500;
const POLL_MS = 300;
/** The soft keyboard of iPadOS slides out after the page has its height back. */
const KEYBOARD_SLIDE_MS = 500;
/** iPadOS lays the buttons of a window over its top edge. */
const BELOW_WINDOW_BUTTONS = 64;
const MARK = { id: "zotlit-test-mark", color: [255, 0, 255], side: 40, top: BELOW_WINDOW_BUTTONS };
/** One call of `input` on Android takes about this long. */
const ANDROID_STEP_MS = 40;
const UINPUT_RANGE = 65535;
const UINPUT_STEP_MS = 16;
/** Android drops the events of a new input device until it has set it up. */
const UINPUT_READY_MS = 1000;
/** `uinput` removes its device at the end of its input, so the input stays open until the last event is through. */
const UINPUT_END_MS = 500;
/** A page in the background gives no answer. */
const SYSTEM_SECONDS = 10;
const TOUCH_SEEN_MS = 1000;
const KEYS = { Back: "KEYCODE_BACK", Enter: "KEYCODE_ENTER", Escape: "KEYCODE_ESCAPE", Delete: "KEYCODE_DEL" };
/** Gboard shows its other keys after about this long. */
const KEYS_CHANGE_MS = 300;
const TO_SYMBOLS = "Symbol keyboard";
const TO_LETTERS = /^letter keyboard$|^abc$/iu;

/**
 * The held phone for a script of your own. A point is [x, y] in the pixels of the page, from the top left corner of the window of Obsidian as the user sees it.
 *
 *   const phone = await connect();
 *   await phone.vault();                                 opens the new, empty vault ZotLitTest, with community plugins on
 *   const api = await phone.zotero();                    connects ZotLitTest to a simulated online library: one paper with a PDF and a highlight, or a FakeZoteroApi of your own
 *   await phone.install("apps/resources/dist-dev", "apps/obsidian/dist-dev");   builds, in this order, into ZotLitTest
 *   await phone.put("a.pdf", "papers/a.pdf");            a file of the Mac into ZotLitTest
 *   await phone.until("all('[data-query-papers-row]').length");   waits for a true value of an expression, and returns it; { seconds: 60 }
 *   await phone.relaunch();                              ends Obsidian and starts it again
 *   await phone.eval("app.vault.getName()");             the JSON value of one expression, with no ; at its end; it can call all(<selector>)
 *   await phone.names();                                 the names on the screen, native parts too; on iOS at most 240, and the search scrolls the page
 *   await phone.at("[data-library-search]");             the centre of the one match in a page; it throws when that point is covered
 *   await phone.tap("Settings");                         by name, { css }, or a point; { hold: 1300 } is a long press
 *   await phone.drag([200, 600], [200, 200]);            from and to are a point or { css }; { hold: 800 } first rests, which selects text; { over } is its time in ms
 *   await phone.drop([120, 40], [120, 300]);             a native drag and drop of a draggable element: a long press lifts it, and the drop lands on the second point
 *   await phone.touch([[0, 100, 300], [400, 40, 300]], [[0, 200, 300], [400, 260, 300]]);   each finger is a list of [ms, x, y]; on Android, two fingers need the full screen
 *   await phone.type("x-ray");                           on the keys of the soft keyboard, which must be open; { clear: true } first empties the field, { gap: 120 } waits so many ms after each key. Lowercase letters, digits and signs
 *   await phone.press("Back");                           or "Enter", "Escape", "Delete"
 *   await phone.keyboard();                              { open, height, top }: its height and its upper edge, in the pixels of the page
 *   await phone.boxes("[data-search-paper]");            each match that the page draws: { text, box, seen }, a box is [left, top, right, bottom]; seen is the part inside the window, its scroll areas and above the keyboard, or null. A cover does not count: at() finds one
 *   await phone.front();                                 the app in front: "md.obsidian", or another one
 *   await phone.shot("a.png");
 *   await phone.turn("landscape");                       or "portrait"
 *   await phone.size(590, 820);                          a window on an iPad, the screen on Android, not on an iPhone; size() fills the screen from each size and place
 *
 * For one of several matches, give nth from 1, or -1 for the last: tap(target, { nth }), at(css, nth).
 * On Android only: type, press.
 * A touch or a key goes only to Obsidian. These calls throw before the touch when another app is in front or the point is in a zone of the system,
 * and after it when the page did not see it: do not catch that error, and send nothing more. A native part gives the page no touch, so tap it by its name.
 * Call only what the check needs, in any order, and clean up nothing: the end of the hold removes ZotLitTest and the secrets of the test,
 * and puts back the builds, the direction and the size.
 */
export async function connect(device) {
  device ??= await heldDevice();
  const android = device.platform === "android";

  const evaluate = (code, seconds) => pageJson(device, "(async (all) => JSON.stringify(await (" + code + "\n) ?? null))(" + QUERY_ALL_WINDOWS + ")", seconds);
  const screen = async () => {
    const { angle, width, height, sides, ratio } = await pageJson(device, PAGE_SCREEN);
    const [across, down] = angle % 180 === 0 ? sides : sides.toReversed();
    return { angle, width, height, across, down, ratio, full: width === across && height === down };
  };

  /** No page of iPadOS knows the place of its window, so the page paints a mark and a screenshot shows where it is. */
  async function findWindow() {
    const { across, down } = await screen();
    const [x, y] = await pageJson(device, "(" + paintMark + ")(" + JSON.stringify(MARK) + ")");
    try {
      const box = await askIos(device, { do: "find-color", color: MARK.color });
      if (!box) throw new Error("the place of the window of Obsidian is not known, because its mark is not on the screen: nothing was touched");
      return [((box[0] + box[2]) / 2) * across - x, ((box[1] + box[3]) / 2) * down - y];
    } finally {
      await evaluate("document.getElementById(" + JSON.stringify(MARK.id) + ")?.remove()");
    }
  }

  const system = () => readSystemScreen(device, SYSTEM_SECONDS);

  async function touchAtScreenPoints({ across, down, angle }, fingers) {
    await askIos(device, { do: "touch", fingers: fingers.map((points) => points.map(([ms, x, y]) => [ms, x / across, y / down])), angle });
  }

  async function touch(...fingers) {
    const now = await screen();
    const scale = android ? now.ratio : 1;
    const send = async () => {
      await evaluate("(" + watchTouches + ")(all, " + cornerOnScreen + ", " + !android + ")");
      await (android ? touchAndroid : touchIos)(now, fingers);
      const report = await evaluate("(" + reportTouches + ")(" + [fingers.length, fingers.every(moves), TOUCH_SEEN_MS] + ")", SYSTEM_SECONDS).catch((error) => ({ noAnswer: error.message }));
      const problem = unseenTouch(fingers, report);
      if (problem) throw new Error("STOP: " + problem + ". Send nothing more, and find out what is on the screen");
    };
    await sendToObsidian(system, send, fingers.map((points) => points.map(([ms, x, y]) => [ms, x * scale, y * scale])));
  }

  async function touchIos(now, fingers) {
    const [left, top] = await topLeft(ipad, now);
    await touchAtScreenPoints(now, fingers.map((points) => points.map(([ms, x, y]) => [ms, x + left, y + top])));
  }

  async function touchAndroid(now, fingers) {
    if (fingers.length > 1) {
      const command = "(cat <<'END'\n" + uinputLines(fingers.map((points) => points.map(([ms, x, y]) => [ms, x / now.width, y / now.height])), now.angle) + "\nEND\nsleep " + (fingers.flat().reduce((last, [ms]) => Math.max(last, ms), 0) + UINPUT_READY_MS + UINPUT_END_MS) / 1000 + ") | uinput -";
      return void (await adb(device, ["shell", command]));
    }
    const [points] = fingers;
    const at = ([, x, y]) => Math.round(x * now.ratio) + " " + Math.round(y * now.ratio);
    const steps = ["input motionevent DOWN " + at(points[0])];
    for (const [index, to] of points.slice(1).entries()) {
      const from = points[index];
      if (at(from) === at(to)) steps.push("sleep " + (to[0] - from[0]) / 1000);
      else {
        const count = Math.max(2, Math.round((to[0] - from[0]) / ANDROID_STEP_MS));
        for (let step = 1; step <= count; step++) steps.push("input motionevent MOVE " + at(from.map((each, axis) => each + ((to[axis] - each) * step) / count)));
      }
    }
    await adb(device, ["shell", [...steps, "input motionevent UP " + at(points.at(-1))].join("; ")]);
  }

  const place = (target, nth) => (Array.isArray(target) ? target : at(target.css, nth));
  async function at(css, nth) {
    const found = await pageJson(device, "(" + placeInPage + ")(" + QUERY_ALL_WINDOWS + ", " + cornerOnScreen + ", " + JSON.stringify({ css, nth }) + ")");
    if (!found.at) throw new NoMatch(found.matches, "the selector " + css);
    if (found.over) throw new Error("the centre of the element is outside the screen or under " + found.over);
    return found.at;
  }

  async function elements() {
    if (!android) return askIos(device, { do: "list" });
    return { elements: await readAndroidScreen((args) => adb(device, args)) };
  }

  async function tap(target, { hold = 60, nth } = {}) {
    if (typeof target !== "string") {
      const [x, y] = await place(target, nth);
      return touch([[0, x, y], [hold, x, y]]);
    }
    if (!android) return tapNameOnIos(target, nth, hold);
    const all = (await elements()).elements;
    const matches = all.filter((each) => each.name === target);
    const found = nth === undefined ? (matches.length === 1 ? matches[0] : undefined) : matches.at(nth > 0 ? nth - 1 : nth);
    if (!found) throw new NoMatch(matches.length, "the name " + JSON.stringify(target), all);
    const { x, y } = middleOf(found);
    await sendToObsidian(system, () => adb(device, ["shell", ["input swipe", x, y, x, y, hold].join(" ")]), [[[0, x, y]]]);
  }

  async function tapNameOnIos(name, nth, hold) {
    await sendToObsidian(system, async (found) => {
      const now = await screen();
      const [corner, size] = [await topLeft(ipad, now), [now.across, now.down]];
      const onScreen = (each) => each.map((edge, index) => (edge + corner[index % 2]) / size[index % 2]);
      const closed = found.zones.filter((each) => each.takesStillFinger);
      const answer = await askIos(device, { do: "tap", name, nth, hold, angle: now.angle, page: onScreen(found.box), zones: closed.map((each) => onScreen(each.box)) });
      if (answer.refused) throw new Error(refusal(found, [[[0, ...answer.refused.map((each, axis) => each * size[axis] - corner[axis])]]]) + ": nothing was sent to the screen");
      if (!answer.touched) throw new NoMatch(answer.matches, "the name " + JSON.stringify(name), answer.elements);
    });
  }

  // A finger that lifts while it moves throws the content, so it rests at the end.
  const dragLine = (a, b, { hold = 60, over = 500, rest = 200 } = {}) => [[0, ...a], [hold, ...a], [hold + over, ...b], [hold + over + rest, ...b]];

  async function drag(from, to, options) {
    await touch(dragLine(await place(from), await place(to), options));
  }

  /** iPadOS gives the page the dragover and the drop of an injected native drag at their place divided by the pixel ratio, so the finger ends at the target times that ratio. */
  async function drop(from, to, { hold = 900, over = 1800, rest = 700 } = {}) {
    const [a, b] = [await place(from), await place(to)];
    const { width, height, ratio } = await screen();
    const end = android ? b : b.map((each) => each * ratio);
    if (end[0] >= width || end[1] >= height) throw new Error("drop() reaches only the points left of " + Math.floor(width / ratio) + " and above " + Math.floor(height / ratio) + " on iOS: move the target there first");
    await touch([[0, ...a], [hold, ...a], [hold + over, ...end], [hold + over + rest, ...end]]);
  }

  const onAndroid = (call) => {
    if (!android) throw new Error(call + "() works on Android only: on iOS, tap a key by its name with tap()");
  };

  async function press(key) {
    onAndroid("press");
    if (!KEYS[key]) throw new Error("press() has no key " + key + ": use " + Object.keys(KEYS).join(", "));
    await sendToObsidian(system, () => adb(device, ["shell", "input keyevent " + KEYS[key]]));
  }

  async function keyboard() {
    const { height, inner } = await evaluate("({ height: parseFloat(getComputedStyle(document.body).getPropertyValue('--keyboard-height')) || 0, inner: innerHeight })");
    // Obsidian can keep --keyboard-height after the keyboard closes, so ask Android.
    const open = android ? /mInputShown=true/u.test(await adb(device, ["shell", "dumpsys input_method"])) : height > 0;
    return { open, height, top: inner - height };
  }

  const front = async () => (await system()).front;

  const boxes = (css) => pageJson(device, "(" + boxesInPage + ")(" + QUERY_ALL_WINDOWS + ", " + JSON.stringify(css) + ")");

  const keysOf = new Map();
  /** uiautomator needs seconds to read the keys, so each layer is read one time for each size of the screen. */
  async function readKeys(layer) {
    const { angle, width, height } = await screen();
    const id = [layer, angle, width, height].join();
    if (!keysOf.has(id)) keysOf.set(id, (await elements()).elements.filter((each) => each.native));
    return keysOf.get(id);
  }

  function keyFor(keys, character) {
    const name = character === " " ? "Space" : character;
    const key = keys.find((each) => each.name === name) ?? keys.find((each) => each.name.endsWith(" " + name));
    if (key || character !== '"') return key;
    // Gboard gives this key no name. It is between * and '.
    const [star, apostrophe] = [keyFor(keys, "*"), keyFor(keys, "'")];
    return star && apostrophe && { box: star.box.map((edge, index) => (edge + apostrophe.box[index]) / 2) };
  }

  async function type(text, { clear = false, gap = 0 } = {}) {
    onAndroid("type");
    if (!(await keyboard()).open) throw new Error("the soft keyboard is closed: tap a field first");
    if (clear) await sendToObsidian(system, () => adb(device, ["shell", "input keycombination KEYCODE_CTRL_LEFT KEYCODE_A; input keyevent KEYCODE_DEL"]));
    let taps = [];
    const flush = async () => {
      if (taps.length > 0) await sendToObsidian(system, () => adb(device, ["shell", taps.join("; ")]));
      taps = [];
    };
    const tapKey = (key, rest) => {
      const { x, y } = middleOf(key);
      taps.push("input tap " + x + " " + y);
      if (rest > 0) taps.push("sleep " + rest / 1000);
    };
    for (const character of text) {
      const letters = await readKeys("letters");
      const key = keyFor(letters, character);
      if (key) {
        tapKey(key, gap);
        continue;
      }
      const toSymbols = letters.find((each) => each.name === TO_SYMBOLS);
      if (toSymbols) tapKey(toSymbols, KEYS_CHANGE_MS);
      await flush();
      const symbols = await readKeys("symbols");
      const [symbol, toLetters] = [keyFor(symbols, character), symbols.find((each) => TO_LETTERS.test(each.name))];
      if (symbol) tapKey(symbol, gap);
      if (toLetters) tapKey(toLetters, KEYS_CHANGE_MS);
      await flush();
      if (!symbol) throw new Error("the keyboard has no key " + character + " in " + letters.concat(symbols).map((each) => each.name).join(" "));
    }
    await flush();
  }

  async function turnTo(angle) {
    const steps = ((angle - (await screen()).angle) / 90 + 4) % 4;
    if (steps === 0) return;
    await askIos(device, { do: "turn", steps });
    await sleep(SETTLE_MS);
  }

  const ipad = {
    page: screen,
    windowTopLeft: findWindow,
    turnTo,
    async closeKeyboard() {
      if (!(await keyboard()).open) return;
      await evaluate("document.activeElement.blur()");
      await until("!parseFloat(getComputedStyle(document.body).getPropertyValue('--keyboard-height'))", { seconds: 5 });
      await sleep(KEYBOARD_SLIDE_MS);
    },
    async drag(from, to) {
      const now = await screen();
      // The handle of the window is at its corner, so only the front counts here.
      await sendToObsidian(system, () => touchAtScreenPoints(now, [dragLine(from, to, { hold: 150, over: 900 })]));
      await sleep(SETTLE_MS);
    },
  };

  const record = join(device.dir, android ? "screen-before.json" : "windows-before.json");
  const readRecord = () => (existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : undefined);

  async function recordScreenBefore({ window = false } = {}) {
    let before = readRecord();
    if (android) {
      if (before) return;
      const [auto, rotation, override] = (await adb(device, ["shell", "settings get system accelerometer_rotation; settings get system user_rotation; wm size | grep Override | sed 's/.*: //'"])).split("\n").map((line) => line.trim());
      before = { auto, rotation, override };
    } else {
      before ??= { angle: (await screen()).angle };
      if (window) before = await withWindowsFound(ipad, before);
    }
    writeFileSync(record, JSON.stringify(before));
  }

  async function turn(to) {
    await recordScreenBefore();
    if (!android) return turnTo(to === "landscape" ? 90 : 0);
    await adb(device, ["shell", "settings put system accelerometer_rotation 0; settings put system user_rotation " + (to === "landscape" ? 1 : 0)]);
    await sleep(SETTLE_MS);
  }

  async function size(width, height) {
    if (!android && width === undefined && (await screen()).full) return;
    await recordScreenBefore({ window: true });
    if (!android) return width === undefined ? fillScreen(ipad) : sizeWindow(ipad, width, height);
    const { ratio } = await screen();
    await adb(device, ["shell", "wm size " + (width === undefined ? "reset" : Math.round(width * ratio) + "x" + Math.round(height * ratio))]);
    await sleep(SETTLE_MS);
  }

  async function putBackScreen() {
    const before = readRecord();
    if (!before) return false;
    if (android) await adb(device, ["shell", "wm size " + (before.override || "reset") + "; settings put system user_rotation " + before.rotation + "; settings put system accelerometer_rotation " + before.auto]);
    else await putBackWindows(ipad, before);
    rmSync(record);
    return true;
  }

  async function shot(path) {
    if (!android) return void (await askIos(device, { do: "shot", path: resolve(path) }));
    const { stdout } = await promisify(execFile)("adb", ["-s", device.serial, "exec-out", "screencap", "-p"], { encoding: "buffer", maxBuffer: 1 << 26 });
    writeFileSync(path, stdout);
  }

  let library;
  async function vault() {
    await removeTestVault(device);
    await makeTestVault(device);
    await evaluate("app.plugins.setEnable(true)");
  }

  async function zotero(api) {
    // The simulated library is TypeScript of the workspace, and the end of a hold runs without it.
    const { serveZotero } = await import("./zotero.mjs");
    library = await serveZotero(device, api);
    return library.api;
  }

  async function install(...folders) {
    const open = await folderOfOpenVault(device, { mustBe: TEST_VAULT });
    for (const folder of folders) await putBuild(device, open, folder);
  }

  async function put(local, pathInVault) {
    await putFiles(device, await folderOfOpenVault(device, { mustBe: TEST_VAULT }), [{ local, pathInVault: vaultPath(pathInVault) }]);
  }

  async function until(code, { seconds = 60 } = {}) {
    let last;
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(POLL_MS)) {
      last = await evaluate(code).catch((error) => error);
      if (last && !(last instanceof Error)) return last;
    }
    throw new Error("in " + seconds + " s, no true value came from " + code + ". The last: " + (last?.message ?? JSON.stringify(last)));
  }

  async function startAgain() {
    await relaunch(device);
    await library?.redirect();
  }

  return {
    device, vault, zotero, install, put, until, relaunch: startAgain, eval: evaluate, screen, at, tap, drag, drop, touch, type, press, keyboard, boxes, front, turn, size, shot, elements, putBackScreen,
    names: async () => (await elements()).elements.map((each) => each.name),
  };
}

/**
 * A touchscreen for the `uinput` command of Android, because `adb shell input` has one finger only.
 * It counts from the top left corner of the upright device.
 */
function uinputLines(fingers, angle) {
  const axis = (code, maximum) => ({ code, info: { value: 0, minimum: 0, maximum, fuzz: 0, flat: 0, resolution: 0 } });
  const lines = [
    { command: "register", name: "ZotLit test fingers", vid: 0x18d1, pid: 0x2c42, bus: "usb", configuration: [{ type: "UI_SET_EVBIT", data: ["EV_KEY", "EV_ABS"] }, { type: "UI_SET_KEYBIT", data: ["BTN_TOUCH"] }, { type: "UI_SET_ABSBIT", data: ["ABS_MT_SLOT", "ABS_MT_TRACKING_ID", "ABS_MT_POSITION_X", "ABS_MT_POSITION_Y"] }, { type: "UI_SET_PROPBIT", data: ["INPUT_PROP_DIRECT"] }], abs_info: [axis("ABS_MT_SLOT", 9), axis("ABS_MT_TRACKING_ID", 9), axis("ABS_MT_POSITION_X", UINPUT_RANGE), axis("ABS_MT_POSITION_Y", UINPUT_RANGE)] },
    { command: "delay", duration: UINPUT_READY_MS },
  ];
  const placeAt = (points, ms) => {
    const next = points.findIndex(([at]) => ms < at);
    if (next < 1) return points.at(next).slice(1);
    const [[from, ...a], [to, ...b]] = [points[next - 1], points[next]];
    return a.map((each, index) => each + ((b[index] - each) * (ms - from)) / (to - from));
  };
  const onPanel = ([x, y]) => ({ 0: [x, y], 90: [1 - y, x], [-90]: [y, 1 - x], 180: [1 - x, 1 - y] })[angle].map((each) => Math.round(each * UINPUT_RANGE));
  const waiting = new Map(fingers.entries());
  const down = new Set();
  for (let ms = 0; waiting.size > 0; ms += UINPUT_STEP_MS) {
    const events = [];
    const before = down.size;
    for (const [slot, points] of waiting) {
      if (ms < points[0][0]) continue;
      events.push("EV_ABS", "ABS_MT_SLOT", slot);
      if (down.has(slot) && ms >= points.at(-1)[0]) {
        events.push("EV_ABS", "ABS_MT_TRACKING_ID", -1);
        down.delete(slot);
        waiting.delete(slot);
        continue;
      }
      if (!down.has(slot)) events.push("EV_ABS", "ABS_MT_TRACKING_ID", slot);
      down.add(slot);
      const [x, y] = onPanel(placeAt(points, ms));
      events.push("EV_ABS", "ABS_MT_POSITION_X", x, "EV_ABS", "ABS_MT_POSITION_Y", y);
    }
    if ((before === 0) !== (down.size === 0)) events.push("EV_KEY", "BTN_TOUCH", before === 0 ? 1 : 0);
    if (events.length > 0) lines.push({ command: "inject", events: [...events, "EV_SYN", "SYN_REPORT", 0] });
    lines.push({ command: "delay", duration: UINPUT_STEP_MS });
  }
  return lines.map((each) => JSON.stringify({ id: 1, ...each })).join("\n");
}

export class NoMatch extends Error {
  constructor(matches, what, elements) {
    super(matches + " elements have " + what + (matches ? ": give nth" : "") + (elements ? ". On the screen:\n" + elements.map((each) => each.name).join("\n") : ""));
  }
}

function cornerOnScreen(page) {
  const view = page.defaultView;
  // The settings of an iPhone are a sheet at the bottom of the screen, and iOS reports no offset for it.
  const isIosSheet = document.body.hasClass("is-ios") && page === app.setting.modalEl.ownerDocument;
  return [view.screenX, view.screenY + (isIosSheet ? innerHeight - view.innerHeight : 0)];
}

/** A touch can close its window, so the record is in the main page. */
export function watchTouches(all, cornerOf, ios) {
  globalThis.zotlitTouches?.stop.abort();
  const [touches, stop] = [{ fingersDown: [], coasted: false }, new AbortController()];
  globalThis.zotlitTouches = { touches, stop };
  const listener = { capture: true, passive: true, signal: stop.signal };
  let touched = false;
  for (const { ownerDocument: page } of all("html")) {
    const [left, top] = cornerOf(page);
    const view = page.defaultView;
    const down = ({ clientX, clientY }) => touches.fingersDown.push([clientX + left, clientY + top]);
    if (!ios) {
      view.addEventListener("touchstart", (event) => {
        for (const finger of event.changedTouches) down(finger);
      }, listener);
      continue;
    }
    view.addEventListener("pointerdown", down, listener);
    for (const type of ["touchstart", "touchend", "touchcancel"]) view.addEventListener(type, (event) => (touched = event.touches.length > 0), listener);
    view.addEventListener("scroll", () => (touches.coasted ||= !touched), listener);
  }
}

async function reportTouches(sent, allMove, limit) {
  if (!globalThis.zotlitTouches) return { pageLoadedAgain: true };
  const { touches, stop } = globalThis.zotlitTouches;
  for (const end = performance.now() + limit; touches.fingersDown.length < sent && !(allMove && touches.coasted) && performance.now() < end; ) await new Promise((next) => setTimeout(next, 50));
  stop.abort();
  delete globalThis.zotlitTouches;
  return touches;
}

function placeInPage(all, cornerOf, { css, nth }) {
  const matches = all(css).filter((each) => each.checkVisibility());
  const element = nth === undefined ? (matches.length === 1 ? matches[0] : undefined) : matches.at(nth > 0 ? nth - 1 : nth);
  if (!element) return JSON.stringify({ matches: matches.length });
  const page = element.ownerDocument;
  const [left, upper] = cornerOf(page);
  const box = element.getBoundingClientRect();
  const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
  const top = page.elementFromPoint(x, y);
  return JSON.stringify({
    at: [x + left, y + upper],
    over: element.contains(top) ? null : (top?.outerHTML.slice(0, 120) ?? "nothing"),
  });
}

async function paintMark({ id, color, side, top }) {
  const mark = Object.assign(document.createElement("div"), { id });
  mark.style.cssText = `position: fixed; z-index: 2147483647; pointer-events: none; background: rgb(${color}); width: ${side}px; height: ${side}px; top: ${top}px; left: calc(50% - ${side / 2}px)`;
  document.documentElement.append(mark);
  // The screen shows the mark some frames after the page draws it.
  for (let frame = 0; frame < 6; frame++) await new Promise((next) => requestAnimationFrame(next));
  const box = mark.getBoundingClientRect();
  return JSON.stringify([box.left + side / 2, box.top + side / 2]);
}

function boxesInPage(all, css) {
  const inside = (box, limit) => [Math.max(box[0], limit[0]), Math.max(box[1], limit[1]), Math.min(box[2], limit[2]), Math.min(box[3], limit[3])];
  const boxOf = (element) => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return [left, top, right, bottom];
  };
  return JSON.stringify(
    all(css)
      .filter((each) => each.checkVisibility())
      .map((element) => {
        const page = element.ownerDocument;
        const view = page.defaultView;
        const keyboard = parseFloat(view.getComputedStyle(page.body).getPropertyValue("--keyboard-height")) || 0;
        const box = boxOf(element);
        let seen = inside(box, [0, 0, view.innerWidth, view.innerHeight - keyboard]);
        for (let around = element.parentElement; around && around !== page.body; around = around.parentElement) if (view.getComputedStyle(around).overflow !== "visible") seen = inside(seen, boxOf(around));
        const onScreen = (edges) => edges.map((edge, index) => Math.round(edge + (index % 2 === 0 ? view.screenX : view.screenY)));
        return { text: element.innerText.replace(/\s+/g, " ").trim().slice(0, 80), box: onScreen(box), seen: seen[2] > seen[0] && seen[3] > seen[1] ? onScreen(seen) : null };
      }),
  );
}
