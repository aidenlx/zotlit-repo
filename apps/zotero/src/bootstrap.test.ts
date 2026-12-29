import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { BootstrapReason } from "./lib/bootstrap-reasons.ts";

interface WindowData {
  id: string;
  version: string;
  rootURI: string;
  window: Window;
}

type WindowHook = (data: WindowData, reason: BootstrapReason) => void;

const DATA = { id: "zotlit@aidenlx.site", version: "1.0.0", rootURI: "/" };
const APP_STARTUP = 1;
const APP_SHUTDOWN = 2;
const ADDON_DISABLE = 4;
const ADDON_ENABLE = 3;
const MAIN_WINDOW_LOAD = 9;

let bootstrap: typeof import("./bootstrap.ts");
const calls: string[] = [];
let dispose: Promise<void> = Promise.resolve();
let instances = 0;

class PluginDouble {
  readonly #name = `plugin ${++instances}`;
  startup(): Promise<void> {
    calls.push(`${this.#name} startup`);
    return Promise.resolve();
  }
  shutdown(): Promise<void> {
    calls.push(`${this.#name} shutdown`);
    return dispose;
  }
  onMainWindowLoad(window: Window): void {
    calls.push(`load ${window.name}`);
  }
  onMainWindowUnload(window: Window): void {
    calls.push(`unload ${window.name}`);
  }
}

function settled(promise: Promise<void>): () => boolean {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  return () => done;
}

beforeEach(async () => {
  vi.useFakeTimers();
  calls.length = 0;
  instances = 0;
  dispose = Promise.resolve();
  vi.stubGlobal("Zotero", { debug: () => {} });
  vi.stubGlobal("Components", {
    classes: {
      "@mozilla.org/scripterror;1": { createInstance: () => ({ init() {} }) },
    },
    interfaces: {},
  });
  vi.stubGlobal("Services", {
    console: { logMessage: () => {} },
    scriptloader: {
      loadSubScriptWithOptions(
        _url: string,
        { target }: { target: { ZotLitZotero?: unknown } },
      ) {
        target.ZotLitZotero = PluginDouble;
      },
    },
  });
  vi.resetModules();
  bootstrap = await import("./bootstrap.ts");
  bootstrap.startup(DATA, APP_STARTUP);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("unloads a window when Zotero passes the window-load reason to the unload hook", () => {
  const onLoad: WindowHook = bootstrap.onMainWindowLoad;
  const onUnload: WindowHook = bootstrap.onMainWindowUnload;
  const window = { name: "main" } as Window;

  onLoad({ ...DATA, window }, MAIN_WINDOW_LOAD);
  onUnload({ ...DATA, window }, MAIN_WINDOW_LOAD);

  expect(calls).toEqual(["plugin 1 startup", "load main", "unload main"]);
});

it("lets Zotero go on 5 s after a dispose that never settles", async () => {
  dispose = Promise.withResolvers<void>().promise;

  const done = settled(bootstrap.shutdown(DATA, APP_SHUTDOWN));
  await vi.advanceTimersByTimeAsync(4999);
  expect(done()).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  expect(done()).toBe(true);
});

it("starts the Companion again only after the last dispose settles", async () => {
  const pending = Promise.withResolvers<void>();
  dispose = pending.promise;

  void bootstrap.shutdown(DATA, ADDON_DISABLE);
  bootstrap.startup(DATA, ADDON_ENABLE);
  await vi.advanceTimersByTimeAsync(1000);
  expect(calls).toEqual(["plugin 1 startup", "plugin 1 shutdown"]);

  pending.resolve();
  await vi.waitFor(() => {
    expect(calls).toContain("plugin 2 startup");
  });
  expect(calls).toEqual([
    "plugin 1 startup",
    "plugin 1 shutdown",
    "plugin 2 startup",
  ]);
});
