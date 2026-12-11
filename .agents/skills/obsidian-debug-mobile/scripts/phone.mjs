import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { join, normalize, relative, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

import { heldDevice } from "./held-device.mjs";

export { heldDevice, sleep };

export const APP = "md.obsidian";
export const RESOURCE_PACK = "zotlit-resources";
const EXIT_FAILED = 1;
export const EXIT_USAGE = 2;
export const EXIT_RESTARTED = 3;

const HERE = import.meta.dirname;
/** The one way to run pymobiledevice3 on this Mac: uv is not on PATH outside mise. */
const PYMOBILEDEVICE3 = ["mise", "x", "uv@0.13.13", "--", "uv", "run", "--no-project", "--with", "pymobiledevice3==11.54.0"];

export function cli({ usage, options = {}, help, positionals = [0, 1] }) {
  const text = usage + "\n\n" + help.trim() + "\n";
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

async function pymobiledevice3(device, args) {
  const result = await run(PYMOBILEDEVICE3[0], [...PYMOBILEDEVICE3.slice(1), "pymobiledevice3", ...args, "--udid", device.serial]);
  if (result.code !== 0) throw new Error("pymobiledevice3 " + args.join(" ") + " failed: " + (result.stderr || result.stdout).trim().split("\n").slice(-3).join(" "));
  return result.stdout.trim();
}

/** Evaluates one JavaScript expression in the Obsidian page; the code goes through stdin. */
export function evaluate(device, code, seconds = 120) {
  return device.platform === "android"
    ? run(process.execPath, [join(HERE, "cdp-eval.mjs"), "-", String(seconds)], { input: code })
    : run(PYMOBILEDEVICE3[0], [...PYMOBILEDEVICE3.slice(1), "python", join(HERE, "ios-eval.py"), "-", String(seconds)], { input: code });
}

export async function pageJson(device, code, seconds = 60) {
  const { code: exit, stdout } = await evaluate(device, code, seconds);
  const answer = stdout.trim().split("\n").at(-1) ?? "";
  if (exit !== 0 || answer.startsWith("ERROR")) throw new Error("the page did not answer (" + (answer || "exit " + exit) + "). Unlock the phone and bring Obsidian to the front, then run again");
  return JSON.parse(answer);
}

const PING = "JSON.stringify({ vault: app.vault.getName(), visibility: document.visibilityState, timeOrigin: performance.timeOrigin })";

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

/** Only relaunch.mjs passes restart: true. */
export async function launchIos(device, bundle, { restart }) {
  const out = await pymobiledevice3(device, ["developer", "dvt", "launch", "--userspace", restart ? "--kill-existing" : "--no-kill-existing", bundle]);
  return Number(/pid (\d+)/.exec(out)?.[1]) || null;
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

/**
 * The open vault and its folder, after a check that it is the vault the caller names.
 * On Android the folder is a path that adb reaches: app storage, or Documents.
 */
export async function openVault(device, vault) {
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

function lanAddress() {
  const all = networkInterfaces();
  const names = ["en0", "en1", ...Object.keys(all).filter((name) => name.startsWith("en"))];
  for (const name of names) {
    const found = all[name]?.find((each) => each.family === "IPv4" && !each.internal);
    if (found) return found.address;
  }
  throw new Error("the Mac has no LAN address on en*: connect it to the network of the iPhone");
}

/**
 * Serves a folder of the Mac to the page of the held phone until disposal.
 * Android: a server on 127.0.0.1 and adb reverse, since the Pixel did not reach the LAN address.
 * iPhone: a server on the LAN address, which requestUrl reaches.
 */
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
  const android = device.platform === "android";
  const host = android ? "127.0.0.1" : lanAddress();
  server.listen(0, host);
  await once(server, "listening");
  const { port } = server.address();
  const stack = new AsyncDisposableStack();
  stack.defer(() => new Promise((closed) => { server.close(closed); server.closeAllConnections(); }));
  if (android) {
    await adb(device, ["reverse", "tcp:" + port, "tcp:" + port]);
    stack.defer(() => adb(device, ["reverse", "--remove", "tcp:" + port]));
  }
  return { url: "http://" + host + ":" + port + "/", [Symbol.asyncDispose]: () => stack.disposeAsync() };
}

/** requestUrl ended Obsidian near 144 MiB on an iPhone SE; this limit keeps room for a busier process. */
const IOS_FILE_LIMIT = 96 * 2 ** 20;

/**
 * Puts local files into the open vault and checks the size that the page reads.
 * files: [{ local, path }], path relative to the vault folder.
 */
export async function putFiles(device, place, files) {
  if (device.platform === "android") {
    for (const { local, path } of files) {
      const target = place.folder + "/" + path;
      await adb(device, ["shell", "mkdir -p '" + target.slice(0, target.lastIndexOf("/")) + "'"]);
      await adb(device, ["push", local, target]);
    }
  } else {
    for (const { local } of files) {
      const { size } = await stat(local);
      if (size > IOS_FILE_LIMIT) throw new Error(local + " has " + size + " bytes: requestUrl ends Obsidian on the iPhone near 144 MiB; split the file");
    }
    await using server = await serve(device, (urlPath) => (/^\/\d+$/.test(urlPath) ? (files[Number(urlPath.slice(1))]?.local ?? null) : null));
    const list = files.map(({ path }, index) => ({ url: server.url + index, path }));
    await pageJson(device, "(async () => { const a = app.vault.adapter; for (const f of " + JSON.stringify(list) + ") { const dir = f.path.split('/').slice(0, -1).join('/'); if (dir && !(await a.exists(dir))) await a.mkdir(dir); const r = await requestUrl({ url: f.url }); await a.writeBinary(f.path, r.arrayBuffer); } return JSON.stringify('written'); })()", 600);
  }
  const sizes = await pageJson(device, "(async () => JSON.stringify(await Promise.all(" + JSON.stringify(files.map(({ path }) => path)) + ".map(async (p) => (await app.vault.adapter.stat(p))?.size ?? null))))()");
  return Promise.all(files.map(async ({ local, path }, index) => {
    const { size } = await stat(local);
    if (sizes[index] !== size) throw new Error("the page reads " + sizes[index] + " bytes at " + path + ", the Mac has " + size + ": the file did not reach the vault");
    return { path, size };
  }));
}

