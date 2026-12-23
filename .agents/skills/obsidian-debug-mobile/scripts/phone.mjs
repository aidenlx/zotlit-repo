import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { basename, join, normalize, relative, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

import { EXIT_NO_HOLD, EXIT_UNREACHABLE, heldDevice } from "./held-device.mjs";

export { heldDevice, sleep };

export const APP = "md.obsidian";
export const RESOURCE_PACK = "zotlit-resources";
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

function uvRun(args, options) {
  const [command, ...prefix] = MISE_UV_RUN_WITH_PYMOBILEDEVICE3;
  return run(command, [...prefix, ...args], options);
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
  const result = await uvRun(["pymobiledevice3", ...args, "--udid", device.serial]);
  if (result.code !== 0) throw new Error("pymobiledevice3 " + args.join(" ") + " failed: " + (result.stderr || result.stdout).trim().split("\n").slice(-3).join(" "));
  return result.stdout.trim();
}

export async function iosScreen(device, job) {
  const result = await uvRun(["--with", "pillow==12.0.0", "python", join(HERE, "ios-screen.py"), device.serial, JSON.stringify(job)]);
  if (result.code !== 0) throw new Error(result.stderr.trim().split("\n").at(-1));
  return JSON.parse(result.stdout.trim().split("\n").at(-1));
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

export function evaluate(device, expression, seconds = 120) {
  const code = "((" + guardSecrets + ")(" + JSON.stringify(TEST_SECRET_PREFIX) + "), " + expression + "\n)";
  return device.platform === "android"
    ? run(process.execPath, [join(HERE, "cdp-eval.mjs"), "-", String(seconds)], { input: code })
    : uvRun(["python", join(HERE, "ios-eval.py"), "-", String(seconds)], { input: code });
}

export async function pageJson(device, code, seconds = 60) {
  const { code: exit, stdout } = await evaluate(device, code, seconds);
  const answer = stdout.trim().split("\n").at(-1) ?? "";
  if (exit !== 0 || answer.startsWith("ERROR")) throw new Error("the page did not answer (" + (answer || "exit " + exit) + "). Unlock the phone and bring Obsidian to the front, then run again");
  return JSON.parse(answer);
}

/** A reload before `started` makes Obsidian open the vault chooser at its next start. */
const PING = `JSON.stringify({ vault: app.vault.getName(), id: app.appId, started: app.workspace?.layoutReady === true && !JSON.parse(localStorage.getItem(app.appId + "-last-startup"))?.isOpening, visibility: document.visibilityState, timeOrigin: performance.timeOrigin })`;

export function ping(device, seconds = 40) {
  return pageJson(device, PING, seconds);
}

export async function appPid(device) {
  const pid =
    device.platform === "android"
      ? await adb(device, ["shell", "pidof " + APP + " || true"])
      : (await pymobiledevice3(device, ["developer", "dvt", "process-id-for-bundle-id", APP])).split("\n").at(-1);
  return Number(pid) || null;
}

export async function startObsidianAgain(device) {
  if (device.platform === "android") {
    await adb(device, ["shell", "am force-stop " + APP]);
    await adb(device, ["shell", "am start -W -n " + APP + "/.MainActivity"]);
  } else {
    await launchOnIos(device, APP, "kill");
  }
}

export async function bringForwardOnIos(device, bundle) {
  await launchOnIos(device, bundle, "keep");
}

async function launchOnIos(device, bundle, existing) {
  const result = await uvRun(["python", join(HERE, "ios-launch.py"), device.serial, bundle, existing]);
  if (result.code !== 0) throw new Error("the start of " + bundle + " failed: " + result.stderr.trim().split("\n").at(-1));
}

export async function waitForPage(device, check, seconds) {
  const deadline = Date.now() + seconds * 1000;
  let last = "no answer";
  while (Date.now() < deadline) {
    try {
      const state = await ping(device, 20);
      if (check(state)) return state;
      last = JSON.stringify(state);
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

function addressThePhoneReaches(device) {
  if (device.platform === "android") return "127.0.0.1";
  const all = networkInterfaces();
  const names = ["en0", "en1", ...Object.keys(all).filter((name) => name.startsWith("en"))];
  for (const name of names) {
    const found = all[name]?.find((each) => each.family === "IPv4" && !each.internal);
    if (found) return found.address;
  }
  throw new Error("the Mac has no LAN address on en*: connect it to the network of the iPhone");
}

export function serveFolder(device, root) {
  const base = resolve(root);
  return serve(device, (urlPath) => {
    const path = resolve(base, "." + urlPath);
    return relative(base, path).startsWith("..") ? null : path;
  });
}

async function serve(device, lookup) {
  const server = createServer(async (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Headers", "*");
    response.setHeader("Access-Control-Expose-Headers", "Content-Length");
    if (request.method === "OPTIONS") return void response.writeHead(204).end();
    const path = lookup(decodeURIComponent(new URL(request.url, "http://x").pathname));
    const info = path === null ? null : await stat(path).catch(() => null);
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

const IOS_FILE_LIMIT = 96 * 2 ** 20;

export async function putFiles(device, place, files) {
  if (device.platform === "android") {
    for (const { local, pathInVault } of files) {
      const target = place.folder + "/" + pathInVault;
      await adb(device, ["shell", "mkdir -p '" + target.slice(0, target.lastIndexOf("/")) + "'"]);
      await adb(device, ["push", local, target]);
    }
  } else {
    for (const { local } of files) {
      const { size } = await stat(local);
      if (size > IOS_FILE_LIMIT) throw new Error(local + " has " + size + " bytes: requestUrl ends Obsidian on the iPhone near 144 MiB; split the file");
    }
    await using server = await serve(device, (urlPath) => (/^\/\d+$/.test(urlPath) ? (files[Number(urlPath.slice(1))]?.local ?? null) : null));
    const list = files.map(({ pathInVault }, index) => ({ url: server.url + index, path: pathInVault }));
    const fetched = await pageJson(device, "(async () => { const a = app.vault.adapter; for (const f of " + JSON.stringify(list) + ") { const dir = f.path.split('/').slice(0, -1).join('/'); if (dir && !(await a.exists(dir))) await a.mkdir(dir); let r; try { r = await requestUrl({ url: f.url }); } catch (e) { return JSON.stringify({ failed: f.path + ': ' + String(e && e.message || e) }); } await a.writeBinary(f.path, r.arrayBuffer); } return JSON.stringify({ failed: null }); })()", 600);
    if (fetched.failed) throw new Error("the page could not fetch the file from the Mac (" + fetched.failed + "). On the first request, iOS asks for Local Network access for Obsidian, and the macOS firewall asks to let node accept incoming connections: the owner allows both, then run again");
  }
  const sizes = await pageJson(device, "(async () => JSON.stringify(await Promise.all(" + JSON.stringify(files.map(({ pathInVault }) => pathInVault)) + ".map(async (p) => (await app.vault.adapter.stat(p))?.size ?? null))))()");
  return Promise.all(files.map(async ({ local, pathInVault }, index) => {
    const { size } = await stat(local);
    if (sizes[index] !== size) throw new Error("the page reads " + sizes[index] + " bytes at " + pathInVault + ", the Mac has " + size + ": the file did not reach the vault");
    return { pathInVault, size };
  }));
}

