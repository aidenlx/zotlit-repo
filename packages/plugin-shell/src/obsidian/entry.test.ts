import { deflateRawSync } from "node:zlib";
import type { App, PluginManifest, Workspace } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { shellEntry } from "./entry.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function entryInWindow(scriptFills: Record<string, unknown>) {
  const appended = Promise.withResolvers<() => void>();
  const window = { Math: { sumPrecise: Math.max } };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", {
    createElement: () => Object.assign(new EventTarget(), { remove: () => {} }),
    head: {
      append: (script: EventTarget) =>
        appended.resolve(() => {
          Object.assign(window, scriptFills);
          script.dispatchEvent(new Event("load"));
        }),
    },
  });
  const start = () => Promise.resolve(undefined);
  const load = vi.fn(() => Promise.resolve(start));
  const belowFloor = vi.fn(() => Promise.resolve(start));
  const Entry = shellEntry(
    {
      floor: { "temporal-polyfill/global": ["Temporal"] },
      piece: () => Promise.resolve(deflateRawSync("").toString("base64")),
      belowFloor,
      load,
    },
    "onload",
  );
  const plugin = new Entry(
    stubService<App>("App", {
      workspace: stubService<Workspace>("Workspace", {}),
    }),
    stubService<PluginManifest>("PluginManifest", { id: "zotlit" }),
  );
  return { plugin, load, belowFloor, runPiece: appended.promise };
}

it("loads the body only after the floor piece has run", async () => {
  const { plugin, load, belowFloor, runPiece } = entryInWindow({
    Temporal: {},
  });
  const loaded = plugin.onload();
  const run = await runPiece;
  expect(load).not.toHaveBeenCalled();
  run();
  await loaded;
  expect(load).toHaveBeenCalledOnce();
  expect(belowFloor).not.toHaveBeenCalled();
});

it("leaves the body unloaded where the floor piece leaves an API missing", async () => {
  const { plugin, load, belowFloor, runPiece } = entryInWindow({});
  const loaded = plugin.onload();
  (await runPiece)();
  await loaded;
  expect(load).not.toHaveBeenCalled();
  expect(belowFloor).toHaveBeenCalledOnce();
});
