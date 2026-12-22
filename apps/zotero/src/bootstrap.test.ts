import { afterEach, beforeEach, expect, it, vi } from "vitest";

import * as bootstrap from "./bootstrap.ts";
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
const MAIN_WINDOW_LOAD = 9;

const calls: string[] = [];

class PluginDouble {
  startup(): Promise<void> {
    return Promise.resolve();
  }
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
  onMainWindowLoad(window: Window): void {
    calls.push(`load ${window.name}`);
  }
  onMainWindowUnload(window: Window): void {
    calls.push(`unload ${window.name}`);
  }
}

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("Services", {
    scriptloader: {
      loadSubScriptWithOptions(
        _url: string,
        { target }: { target: { ZotLitZotero?: unknown } },
      ) {
        target.ZotLitZotero = PluginDouble;
      },
    },
  });
  bootstrap.startup(DATA, APP_STARTUP);
});

afterEach(() => {
  bootstrap.shutdown(DATA, APP_SHUTDOWN);
  vi.unstubAllGlobals();
});

it("unloads a window when Zotero passes the window-load reason to the unload hook", () => {
  const onLoad: WindowHook = bootstrap.onMainWindowLoad;
  const onUnload: WindowHook = bootstrap.onMainWindowUnload;
  const window = { name: "main" } as Window;

  onLoad({ ...DATA, window }, MAIN_WINDOW_LOAD);
  onUnload({ ...DATA, window }, MAIN_WINDOW_LOAD);

  expect(calls).toEqual(["load main", "unload main"]);
});
