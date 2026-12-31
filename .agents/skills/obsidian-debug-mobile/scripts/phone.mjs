import { execFile, spawn } from "node:child_process";
import { createReadStream, openSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { basename, join, normalize, relative, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs, promisify } from "node:util";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

import { ANDROID_SCREEN_COMMAND, androidScreen, iosScreen, OBSIDIAN } from "@zotlit/scripts/system-zones";

import { EXIT_NO_HOLD, EXIT_UNREACHABLE, heldDevice } from "./held-device.mjs";

export { heldDevice, sleep };

export const APP = OBSIDIAN;
/** The packs, which stay disabled: ZotLit and ZotLit Reader read their files. */
export const PACKS = ["zotlit-resources", "zotlit-reader-pack"];
const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;
export const EXIT_RESTARTED = 3;
const SHARED_EXITS = {
  [EXIT_USAGE]: "usage error",
  [EXIT_NO_HOLD]: "no hold: take the Device Slot first",
  [EXIT_UNREACHABLE]: "the held phone is not reachable (the message says what to do)",
};

const HERE = import.meta.dirname;
const MISE_UV_RUN_WITH_PYMOBILEDEVICE3 = ["mise", "x", "uv@0.13.13", "--", "uv", "run", "--no-project", "--with", "pymobiledevice3==11.54.0"];

export function cli({ usage, options = {}, help, exits, positionals = [0, 1] }) {
  const script = basename(process.argv[1]);
  process.on("uncaughtException", (error) => fail(script + ": " + error.message));
  const table = { ...exits };
  for (const [code, meaning] of Object.entries(SHARED_EXITS)) table[code] = table[code] ? table[code] + ", or " + meaning : meaning;
  const codes = Object.entries(table).map(([code, meaning]) => "  " + code.padEnd(4) + meaning);
  const text = usage + "\n\n" + help.trim() + "\n\nExit codes:\n" + codes.join("\n") + "\n";
  let parsed;
  try {
    parsed = parseArgs({ options: { ...options, help: { type: "boolean" } }, allowPositionals: true });
  } catch (error) {
    fail(error.message + "\nusage: " + usage + " (--help gives the contract)", EXIT_USAGE);
  }
  if (parsed.values.help) {
    console.log(text);
    process.exit(0);
  }
  const [least, most] = positionals;
  if (parsed.positionals.length < least || parsed.positionals.length > most)
    fail("usage: " + usage + " (--help gives the contract)", EXIT_USAGE);
  return parsed;
}

export function fail(message, code = EXIT_FAILED) {
  console.error(message);
  process.exit(code);
}

function run(command, args, { input } = {}) {
  return new Promise((done, failed) => {
    const child = spawn(command, args, { stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", failed);
    child.on("close", (code, signal) => done({ code: code ?? 128, signal, stdout, stderr }));
    if (input !== undefined) child.stdin.end(input);
  });
}

export async function adb(device, args) {
  return (await promisify(execFile)("adb", ["-s", device.serial, ...args], { encoding: "utf8", maxBuffer: 1 << 26 })).stdout.trim();
}

export async function pymobiledevice3(device, args) {
  const [command, ...prefix] = MISE_UV_RUN_WITH_PYMOBILEDEVICE3;
  const result = await run(command, [...prefix, "pymobiledevice3", ...args, "--udid", device.serial]);
  if (result.code !== 0) throw new Error("pymobiledevice3 " + args.join(" ") + " failed: " + (result.stderr || result.stdout).trim().split("\n").slice(-3).join(" "));
  return result.stdout.trim();
}

const CONNECT_SECONDS = 60;

/** A new connection to an iPhone takes up to 10 s, so one ios-phone.py keeps it for all scripts of a hold. */
export async function askIos(device, job) {
  const { socket, log } = await connectIos(device);
  socket.write(JSON.stringify(job) + "\n");
  const line = await text(socket);
  if (!line) throw new Error("the connection to the iPhone ended. Its log is " + log);
  const answer = JSON.parse(line);
  if (answer.error) throw new Error(answer.error);
  return answer.value;
}

async function connectIos(device) {
  const path = "/tmp/zotlit-ios-" + device.hold.token.slice(0, 13) + ".sock";
  const log = join(device.dir, "ios-phone.log");
  let child;
  for (const end = Date.now() + CONNECT_SECONDS * 1000; Date.now() < end; await sleep(100)) {
    const socket = connect(path);
    const open = await once(socket, "connect").then(() => true, () => false);
    if (open) return { socket, log };
    if (child?.exitCode) break;
    if (child) continue;
    const [command, ...prefix] = MISE_UV_RUN_WITH_PYMOBILEDEVICE3;
    const out = openSync(log, "w");
    child = spawn(command, [...prefix, "--with", "pillow==12.0.0", "python", join(HERE, "ios-phone.py"), device.serial, path, join(device.dir, "slot-0", "owner.json"), device.hold.token], { stdio: ["ignore", out, out], detached: true, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    child.unref();
  }
  throw new Error("no connection to the iPhone. Its log is " + log);
}

export const TEST_SECRET_PREFIX = "zotlit-test-";
export const REMOVE_SECRET_GUARD = "delete app.secretStorage.deleteSecret;";

/**
 * Before Obsidian 1.16, all vaults on a phone or tablet use one keychain, so
 * listSecrets() in a test vault also gives the keys of the owner. A test that
 * deleted each of them deleted the keys of every vault.
 */
function guardSecrets(prefix) {
  const secrets = globalThis.app?.secretStorage;
  if (!secrets) return;
  secrets.deleteSecret = (id) => {
    if (!id.startsWith(prefix)) throw new Error("REFUSED: " + id + " stays. Before Obsidian 1.16, all vaults on a device use one keychain, so a test deletes only its own secrets: start their ids with " + prefix + ". disposable-vault.mjs remove removes a test vault");
    return Object.getPrototypeOf(secrets).deleteSecret.call(secrets, id);
  };
}

export async function evaluate(device, expression, seconds = 120) {
  const code = "((" + guardSecrets + ")(" + JSON.stringify(TEST_SECRET_PREFIX) + "), " + expression + "\n)";
  if (device.platform === "android") return run(process.execPath, [join(HERE, "cdp-eval.mjs"), "-", String(seconds)], { input: code });
  const answer = await askIos(device, { do: "eval", code, seconds });
  return { code: answer.code, stdout: answer.line + "\n", stderr: "" };
}

export async function pageJson(device, code, seconds = 60) {
  const { code: exit, stdout } = await evaluate(device, code, seconds);
  const lines = stdout.trim().split("\n");
  if (exit !== 0 || lines[0].startsWith("ERROR")) throw new Error("the page gave no value (" + (lines[0] || "exit " + exit) + ")");
  return JSON.parse(lines.at(-1));
}

/**
 * Obsidian sets isOpening while it opens a vault. A page that ends before `started` leaves it, and then each
 * later page stays on the start page, with no `app`, until a person opens the vault. That vault is `unfinished`.
 */
const PING = `JSON.stringify({ ...(globalThis.app?.vault
  ? { vault: app.vault.getName(), id: app.appId, started: app.workspace?.layoutReady === true && !JSON.parse(localStorage.getItem(app.appId + "-last-startup"))?.isOpening }
  : { vault: null, unfinished: document.querySelector(".mobile-onboarding-vault-hint.mod-warning") && localStorage.getItem("mobile-selected-vault") }),
  visibility: document.visibilityState, timeOrigin: performance.timeOrigin })`;

export function ping(device, seconds = 40) {
  return pageJson(device, PING, seconds);
}

export async function appPid(device) {
  const pid =
    device.platform === "android"
      ? await adb(device, ["shell", "pidof " + APP + " || true"])
      : await askIos(device, { do: "pid", bundle: APP });
  return Number(pid) || null;
}

export async function startObsidianAgain(device) {
  if (device.platform === "android") {
    await adb(device, ["shell", "am force-stop " + APP]);
    await adb(device, ["shell", "am start -W -n " + APP + "/.MainActivity"]);
  } else {
    await askIos(device, { do: "launch", bundle: APP, kill: true });
  }
}

function openUnfinishedVault(device, id) {
  return pageJson(device, `(() => { const key = ${JSON.stringify(id + "-last-startup")}; localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), isOpening: false })); setTimeout(() => location.reload(), 500); return "true"; })()`);
}

/** Resolves with the state of the new page. */
export async function relaunch(device) {
  const before = await ping(device, 20).catch(() => null);
  await startObsidianAgain(device);
  return waitForPage(device, (state) => state.visibility === "visible" && (!before || Math.abs(state.timeOrigin - before.timeOrigin) > 1000), 90);
}

export async function bringForwardOnIos(device, bundle) {
  await askIos(device, { do: "launch", bundle, kill: false });
}

/** A running Obsidian keeps its page. */
export async function bringObsidianForward(device) {
  if (device.platform === "android") await adb(device, ["shell", "am start -W -n " + APP + "/.MainActivity"]);
  else await bringForwardOnIos(device, APP);
}

const IOS_SCREEN = `(() => { const style = getComputedStyle(document.body); const px = (name) => parseFloat(style.getPropertyValue(name)) || 0; return JSON.stringify({ visibility: document.visibilityState, width: innerWidth, height: innerHeight, safeAreaInsets: ["top", "right", "bottom", "left"].map((edge) => px("--safe-area-inset-" + edge)), keyboardHeight: px("--keyboard-height") }); })()`;

export async function readSystemScreen(device, seconds) {
  if (device.platform === "android") return androidScreen(await adb(device, ["shell", ANDROID_SCREEN_COMMAND]));
  return iosScreen(await pageJson(device, IOS_SCREEN, seconds));
}

export async function waitForPage(device, check, seconds) {
  const deadline = Date.now() + seconds * 1000;
  let last = "no answer";
  while (Date.now() < deadline) {
    try {
      const state = await ping(device, 20);
      if (state.vault !== null && check(state)) return state;
      last = JSON.stringify(state);
      if (state.unfinished) {
        console.error("Obsidian shows its start page, because the vault " + state.unfinished + " did not finish opening; opening it again.");
        await openUnfinishedVault(device, state.unfinished);
      }
    } catch (error) {
      last = error.message;
    }
    await sleep(2000);
  }
  throw new Error("the page did not reach the state in " + seconds + " s; last answer: " + last);
}

export async function folderOfOpenVault(device, { mustBe: vault }) {
  const page = await pageJson(device, "JSON.stringify({ vault: app.vault.getName(), uri: app.vault.adapter.fs?.uri ?? null, base: app.vault.adapter.basePath, config: app.vault.configDir })");
  if (page.vault !== vault) throw new Error("Obsidian shows the vault " + page.vault + ", not " + vault + ". Open " + vault + " on the phone, or name the open vault");
  if (!page.uri) throw new Error("the vault adapter has no fs.uri: Obsidian changed how it stores the vault; read app.vault.adapter in the page");
  const folder = decodeURIComponent(new URL(page.uri).pathname).replace(/\/$/, "") + "/" + page.base;
  return { vault, folder, config: page.config };
}

export function vaultPath(path) {
  const clean = normalize(path).replace(/^\.\//, "").replace(/\/$/, "");
  if (clean.startsWith("/") || clean === ".." || clean.startsWith("../")) throw new Error(path + " is not a path inside the vault: give it relative to the vault folder");
  return clean;
}

export function addressThePhoneReaches(device) {
  if (device.platform === "android") return "127.0.0.1";
  const all = networkInterfaces();
  const names = ["en0", "en1", ...Object.keys(all).filter((name) => name.startsWith("en"))];
  for (const name of names) {
    const found = all[name]?.find((each) => each.family === "IPv4" && !each.internal);
    if (found) return found.address;
  }
  throw new Error("the Mac has no LAN address on en*: connect it to the network of the iPhone");
}

export async function serveFolder(device, root) {
  const base = resolve(root);
  const server = createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "*");
    response.setHeader("Access-Control-Expose-Headers", "Content-Length");
    if (request.method === "OPTIONS") return void response.writeHead(204).end();
    const path = resolve(base, "." + decodeURIComponent(new URL(request.url, "http://x").pathname));
    const info = relative(base, path).startsWith("..") ? null : await stat(path).catch(() => null);
    if (!info?.isFile()) return void response.writeHead(404).end();
    response.writeHead(200, { "Content-Length": info.size, "Content-Type": "application/octet-stream" });
    if (request.method === "HEAD") return void response.end();
    createReadStream(path).pipe(response);
  });
  const host = addressThePhoneReaches(device);
  server.listen(0, host);
  await once(server, "listening");
  const { port } = server.address();
  const stack = new AsyncDisposableStack();
  stack.defer(() => new Promise((closed) => { server.close(closed); server.closeAllConnections(); }));
  if (device.platform === "android") {
    await adb(device, ["reverse", "tcp:" + port, "tcp:" + port]);
    stack.defer(() => adb(device, ["reverse", "--remove", "tcp:" + port]));
  }
  return { url: "http://" + host + ":" + port + "/", [Symbol.asyncDispose]: () => stack.disposeAsync() };
}

export async function putFiles(device, place, files) {
  if (device.platform === "android") {
    for (const { local, pathInVault } of files) {
      const target = place.folder + "/" + pathInVault;
      await adb(device, ["shell", "mkdir -p '" + target.slice(0, target.lastIndexOf("/")) + "'"]);
      await adb(device, ["push", local, target]);
    }
  } else {
    const inDocuments = place.folder.split("/Documents/")[1];
    if (inDocuments === undefined) throw new Error("the vault is in " + place.folder + ", and the cable reaches only the vaults in the folder of Obsidian on the iPhone");
    await askIos(device, { do: "push", files: files.map(({ local, pathInVault }) => [resolve(local), inDocuments + "/" + pathInVault]) });
  }
  const sizes = await pageJson(device, "(async () => JSON.stringify(await Promise.all(" + JSON.stringify(files.map(({ pathInVault }) => pathInVault)) + ".map(async (p) => (await app.vault.adapter.stat(p))?.size ?? null))))()");
  return Promise.all(files.map(async ({ local, pathInVault }, index) => {
    const { size } = await stat(local);
    if (sizes[index] !== size) throw new Error("the page reads " + sizes[index] + " bytes at " + pathInVault + ", the Mac has " + size + ": the file did not reach the vault");
    return { pathInVault, size };
  }));
}

