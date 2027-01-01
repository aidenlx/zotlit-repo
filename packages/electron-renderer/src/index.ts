import { execFile } from "node:child_process";
import { accessSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { PluginOption } from "vite";
import { build } from "vite";

import { sqlPlugin } from "@zotlit/config/sql-module";
import {
  getPackageRoot,
  getWorkspaceRoot,
} from "@zotlit/scripts/package-roots";

/** Reads path.txt because require("electron") downloads a missing binary, and the test workers would race on that download. */
export function electronBinary(
  env: NodeJS.ProcessEnv,
  electron: string,
): string {
  if (env.ZOTLIT_TEST_ELECTRON_PATH) return env.ZOTLIT_TEST_ELECTRON_PATH;
  try {
    const binary = join(
      electron,
      "dist",
      readFileSync(join(electron, "path.txt"), "utf8"),
    );
    accessSync(binary);
    return binary;
  } catch (cause) {
    throw new Error(
      "This test runs in Electron, and this checkout has no Electron binary. Install it from the repository root: node packages/electron-renderer/node_modules/electron/install.js",
      { cause },
    );
  }
}

const testElectron = electronBinary(
  process.env,
  dirname(createRequire(import.meta.url).resolve("electron/package.json")),
);

export function electronEnvironment(
  parent: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env = { ...parent };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/** Electron exits with code 0 on SIGTERM, which `execFile` reports as a success, so the limit ends it with SIGKILL. */
export async function runElectronProcess(options: {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
}): Promise<{ stdout: string; stderr: string }> {
  try {
    return await promisify(execFile)(options.command, options.args, {
      env: options.env,
      timeout: options.timeoutMs,
      killSignal: "SIGKILL",
    });
  } catch (error) {
    if (error instanceof Error && "killed" in error && error.killed === true)
      throw new Error(
        `The test Electron did not finish within ${options.timeoutMs} ms`,
        { cause: error },
      );
    throw error;
  }
}

/** Presses Tab as a person does, which a script in the page cannot: a Tab event that a script sends does not move the focus. */
export type PressTab = (options?: { readonly back?: boolean }) => Promise<void>;

/** Presses a key with its default action, such as the scroll of Space or the click of Enter on a link. */
export type PressKey = (key: "Enter" | "Space") => Promise<void>;

export type PaintedPage = () => Promise<`data:image/png;base64,${string}`>;

export async function runInElectron(options: {
  entry: string;
  name: string;
  marker: string;
  timeoutMs?: number;
  minimized?: boolean;
  plugins?: PluginOption[];
  alias?: Record<string, string>;
  define?: Record<string, string>;
}): Promise<unknown> {
  const workspaceRoot = await getWorkspaceRoot(options.entry);
  const parent = resolve(workspaceRoot, ".scratch");
  await mkdir(parent, { recursive: true });
  await using resources = new AsyncDisposableStack();
  const folder = resources.adopt(
    await mkdtemp(resolve(parent, `${options.name}-`)),
    (path) => rm(path, { recursive: true, force: true }),
  );
  const output = await build({
    configFile: false,
    plugins: [sqlPlugin(), options.plugins],
    worker: { plugins: () => [sqlPlugin()] },
    logLevel: "silent",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      ...options.define,
    },
    resolve: {
      alias: {
        "@": resolve(getPackageRoot(options.entry), "src"),
        ...options.alias,
      },
    },
    build: {
      write: false,
      lib: { entry: options.entry, name: options.name, formats: ["iife"] },
    },
  });
  const result = Array.isArray(output) ? output[0]! : output;
  if (!("output" in result)) throw new Error("Expected a bundled entry");
  const chunk = result.output.find((part) => part.type === "chunk");
  if (!chunk) throw new Error("Missing entry bundle");
  const script = resolve(folder, "main.cjs");
  const preload = resolve(folder, "preload.cjs");
  await writeFile(
    preload,
    `
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("pressTab", (options) => ipcRenderer.invoke("press-tab", options));
contextBridge.exposeInMainWorld("pressKey", (key) => ipcRenderer.invoke("press-key", key));
contextBridge.exposeInMainWorld("paintedPage", () => ipcRenderer.invoke("painted-page"));
`,
  );
  const offScreen = options.minimized && process.platform !== "win32";
  const minimize = options.minimized
    ? `
    window.show();
    window.minimize();
    for (let attempt = 0; attempt < 40; attempt++) {
      if ((await window.webContents.executeJavaScript("document.visibilityState")) === "hidden") break;
      const { promise, resolve } = Promise.withResolvers();
      setTimeout(resolve, 100);
      await promise;
    }`
    : "";
  await writeFile(
    script,
    `
const { app, BrowserWindow, ipcMain } = require("electron");
// A busy Mac starves the process of a hidden window, whose priority Chromium lowers. The window stays hidden and its timers stay throttled.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.dock?.hide();
app.setPath("userData", ${JSON.stringify(resolve(folder, "profile"))});
app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false${offScreen ? ",\n    x: -10000,\n    y: -10000" : ""},
    webPreferences: { preload: ${JSON.stringify(preload)} }
  });
  const attached = async () => {
    const page = window.webContents.debugger;
    if (!page.isAttached()) {
      page.attach();
      await page.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    }
    return page;
  };
  ipcMain.handle("painted-page", async () => {
    // A hidden window gives no frame under Xvfb or on Windows, and the picture waits for one.
    if (process.platform !== "darwin") window.showInactive();
    const page = await attached();
    const { cssLayoutViewport } = await page.sendCommand("Page.getLayoutMetrics");
    const { pageX: x, pageY: y, clientWidth: width, clientHeight: height } = cssLayoutViewport;
    const { data } = await page.sendCommand("Page.captureScreenshot", { clip: { x, y, width, height, scale: 1 } });
    return "data:image/png;base64," + data;
  });
  ipcMain.handle("press-tab", async (_event, { back = false } = {}) => {
    const page = await attached();
    const key = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: back ? 8 : 0 };
    await page.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await page.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  });
  ipcMain.handle("press-key", async (_event, name) => {
    const page = await attached();
    const enter = { key: "Enter", windowsVirtualKeyCode: 13, text: "\\r" };
    const space = { key: " ", windowsVirtualKeyCode: 32, text: " " };
    const key = { code: name, ...(name === "Enter" ? enter : space) };
    await page.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", ...key });
    await page.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", ...key, text: undefined });
  });
  try {
    await window.loadFile(${JSON.stringify(resolve(folder, "index.html"))});
    ${minimize}
    const result = await window.webContents.executeJavaScript(${JSON.stringify(`${chunk.code}\n${options.name}.run(window.pressTab, window.paintedPage, window.pressKey)`)});
    process.stdout.write(${JSON.stringify(`${options.marker}=`)} + JSON.stringify(result) + "\\n");
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
`,
  );
  await writeFile(
    resolve(folder, "index.html"),
    `<!doctype html><title>${options.name}</title>`,
  );
  const { stdout } = await runElectronProcess({
    command: testElectron,
    args: [script],
    timeoutMs: options.timeoutMs ?? 30_000,
    env: electronEnvironment(process.env),
  });
  const line = stdout
    .split("\n")
    .find((value) => value.startsWith(`${options.marker}=`));
  if (!line) throw new Error(`Missing ${options.marker} in Electron output`);
  return JSON.parse(line.slice(options.marker.length + 1));
}
