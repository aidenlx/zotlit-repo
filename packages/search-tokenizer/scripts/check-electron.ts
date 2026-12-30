#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { AddonProbe } from "./addon-probe.ts";
import { addonFailure, startClones } from "./addon-probe.ts";

type Facts = {
  electron: string;
  release: string;
  archives: Record<string, string>;
};

const packageRoot = resolve(import.meta.dirname, "..");
const facts = JSON.parse(
  readFileSync(join(packageRoot, "electron.json"), "utf8"),
) as Facts;

const MIB = 1024 * 1024;

const values = await yargs(hideBin(process.argv))
  .command(
    "$0 <library>",
    `check-electron: load a built Search Tokenizer library or the ZotLit Native Addon (.node) into Electron ${facts.electron}, in the renderer and in a Worker`,
  )
  .positional("library", {
    describe: "the path of the built library",
    type: "string",
    demandOption: true,
  })
  .option("arch", {
    describe: "the architecture of the Electron release archive",
    type: "string",
    default: process.arch,
  })
  .option("cache", {
    describe: "the directory that keeps the unpacked Electron",
    type: "string",
    default: join(packageRoot, "dist", "electron"),
  })
  .epilogue(
    [
      `The Electron comes from ${facts.release}: the archive of this platform and --arch, checked against its SHA-256 in electron.json and kept unpacked in --cache.`,
      "Search Tokenizer: the renderer and the Worker each compare the tokens of the smoke strings with fixtures/smoke.json.",
      "Native Addon: the renderer and the Worker, at the same time, each clone a file of 64 MiB in the temporary folder, and a file of 1 MiB 100 times at once. Before that, a Worker ends while its clones run. scripts/addon-probe.ts has the checks.",
      "Linux needs a display: run the check under xvfb-run.",
    ].join("\n"),
  )
  .strict()
  .parse();
const { library } = values;

const archive = `electron-v${facts.electron}-${process.platform}-${values.arch}.zip`;
const expected = facts.archives[archive];
if (expected === undefined) throw new Error(`electron.json pins no ${archive}`);
const cache = resolve(values.cache);
const unpacked = join(cache, archive.slice(0, -".zip".length));
if (!existsSync(unpacked)) {
  mkdirSync(cache, { recursive: true });
  const response = await fetch(`${facts.release}/${archive}`);
  if (!response.ok)
    throw new Error(`${archive}: ${response.status} ${response.statusText}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== expected)
    throw new Error(`${archive}: SHA-256 ${sha256}, not ${expected}`);
  const zip = join(cache, archive);
  writeFileSync(zip, bytes);
  mkdirSync(unpacked);
  if (process.platform === "win32")
    execFileSync(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"),
      ["-xf", zip, "-C", unpacked],
    );
  else execFileSync("unzip", ["-q", zip, "-d", unpacked]);
  rmSync(zip);
}
const binary = {
  darwin: join(unpacked, "Electron.app", "Contents", "MacOS", "Electron"),
  linux: join(unpacked, "electron"),
  win32: join(unpacked, "electron.exe"),
}[process.platform as "darwin" | "linux" | "win32"];

const path = resolve(library);
const app = mkdtempSync(join(tmpdir(), "search-tokenizer-electron-"));
const tokenizerProbe = `
const { DatabaseSync } = require("node:sqlite");
const smoke = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(join(packageRoot, "fixtures", "smoke.json"))}, "utf8"));
function failure() {
  const db = new DatabaseSync(":memory:", { allowExtension: true });
  db.loadExtension(${JSON.stringify(path.slice(0, path.length - extname(path).length))}, "sqlite3_zotlit_init");
  db.enableLoadExtension(false);
  db.exec("CREATE VIRTUAL TABLE smoke USING fts5(body, tokenize='zotlit')");
  const tokens = smoke.documents.map((text) => JSON.parse(db.prepare("SELECT zot_tokens(?) AS t").get(text).t));
  return JSON.stringify(tokens) === JSON.stringify(smoke.expected.tokens) ? undefined : "tokens differ from fixtures/smoke.json";
}
`;
const probed: AddonProbe = {
  library: path,
  large: join(app, "large.bin"),
  small: join(app, "small.bin"),
  unfinished: Array.from({ length: 500 }, (_, index) =>
    join(app, `unfinished-${index}.bin`),
  ),
};
const addonProbe = `
${addonFailure.toString()}
const failure = (context) => addonFailure(${JSON.stringify(probed)}, context);
`;
const addonStop = `
${startClones.toString()}
startClones(${JSON.stringify(probed)});
postMessage("started");
`;
const isAddon = extname(path) === ".node";
const probe = `
${isAddon ? addonProbe : tokenizerProbe}
async function check(context) {
  const { electron } = process.versions;
  const error = electron !== ${JSON.stringify(facts.electron)}
    ? \`Electron \${electron}, not ${facts.electron}\`
    : await Promise.resolve(context).then(failure).catch(String);
  return { context, electron, ok: error === undefined, error };
}
`;
const page = `<!doctype html><meta charset="utf-8"><script>
const { ipcRenderer } = require("electron");
window.onerror = (message) => ipcRenderer.send("checked", [{ context: "renderer", ok: false, error: String(message) }]);
${probe}
const workerOf = (source) => new Worker(URL.createObjectURL(new Blob([source])));
${
  isAddon
    ? `const stopped = workerOf(${JSON.stringify(addonStop)});
stopped.onmessage = () => stopped.terminate();`
    : ""
}
const worker = workerOf(${JSON.stringify(probe)} + "check('worker').then(postMessage);");
const renderer = check("renderer");
const send = async (worker) => ipcRenderer.send("checked", [await renderer, worker]);
worker.onmessage = ({ data }) => send(data);
worker.onerror = (event) => send({ context: "worker", ok: false, error: event.message });
</script>`;
const main = `
const { app, BrowserWindow, ipcMain } = require("electron");
app.setPath("userData", ${JSON.stringify(join(app, "profile"))});
const fail = (error) => { console.log(JSON.stringify([{ context: "app", ok: false, error }])); app.exit(1); };
const timer = setTimeout(() => fail("no result within 60 s"), 60000);
ipcMain.once("checked", (_event, results) => {
  clearTimeout(timer);
  console.log(JSON.stringify(results));
  app.exit(results.every((result) => result.ok) ? 0 : 1);
});
app.whenReady().then(() => {
  const window = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, nodeIntegrationInWorker: true, contextIsolation: false, sandbox: false } });
  window.webContents.on("did-fail-load", (_event, code, description) => fail(\`page load: \${code} \${description}\`));
  window.webContents.on("render-process-gone", (_event, details) => fail(\`renderer: \${details.reason}\`));
  window.loadFile(${JSON.stringify(join(app, "page.html"))});
});
`;
try {
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({ name: "search-tokenizer-check", main: "main.cjs" }),
  );
  writeFileSync(join(app, "main.cjs"), main);
  writeFileSync(join(app, "page.html"), page);
  if (isAddon) {
    writeFileSync(probed.large, randomBytes(64 * MIB));
    writeFileSync(probed.small, randomBytes(MIB));
  }
  const args = process.platform === "linux" ? ["--no-sandbox", app] : [app];
  const output = execFileSync(binary, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  const line = output
    .trim()
    .split("\n")
    .findLast((text) => text.startsWith("["));
  const results = JSON.parse(line ?? "[]") as {
    context: string;
    ok: boolean;
  }[];
  const passed = ["renderer", "worker"].every((context) =>
    results.some((result) => result.context === context && result.ok),
  );
  if (!passed)
    throw new Error(
      `no passing result from the renderer and the Worker: ${line}`,
    );
  console.log(
    `${library}: loads in Electron ${facts.electron} in the renderer and in a Worker: ${line}`,
  );
} catch (error) {
  const output =
    error instanceof Error && "stdout" in error ? String(error.stdout) : "";
  console.error(
    `${library}: the check in Electron ${facts.electron} failed: ${String(error)}\n${output}`,
  );
  process.exitCode = 1;
} finally {
  rmSync(app, { recursive: true, force: true });
}
