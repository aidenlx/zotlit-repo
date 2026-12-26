import { deflateRawSync } from "node:zlib";
import type { App, PluginManifest, Workspace } from "obsidian";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { answerConfirmation } from "@zotlit/obsidian-kit/__fixtures__/confirm.ts";
import {
  Notice,
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { StartedShell } from "./entry.ts";
import { shellEntry } from "./entry.ts";
import type { PluginBuild } from "./plugin-version.ts";
import { usableMeasure } from "./startup-marks.ts";

const MINIMUM = {
  minElectronVersion: "43.0.0",
  mobileFloor: { androidWebView: "149", ios: "26.2" },
};

type System = "desktop" | "android" | "ios";

function runOn(system: System, version: string | null) {
  setMockPlatform({
    isDesktopApp: system === "desktop",
    isMobile: system !== "desktop",
    isAndroidApp: system === "android",
    isIosApp: system === "ios",
  });
  vi.spyOn(Platform, "electronVersion").mockReturnValue(version);
  vi.spyOn(Platform, "androidWebViewVersion").mockReturnValue(version);
  vi.spyOn(Platform, "iosVersion").mockResolvedValue(version);
}

beforeEach(() => {
  runOn("desktop", "43.0.0");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetMockPlatform();
});

const RELEASE: PluginBuild = { version: "2.2.6", development: false };

const DIR = ".obsidian/plugins/zotlit";
const DATA = '{"__VERSION__":11,"release.previous-version":"2.2.7"}';

function device(manifest: string) {
  const files = new Map([
    [
      `${DIR}/manifest.json`,
      JSON.stringify({ id: "zotlit", version: manifest }),
    ],
    [`${DIR}/data.json`, DATA],
  ]);
  const storage = new Map<string, unknown>();
  const touched: string[] = [];
  const app = {
    loadLocalStorage: (key: string): unknown => storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => {
      if (value) storage.set(key, value);
      else storage.delete(key);
    },
    vault: stubService<App["vault"]>("Vault", {
      getName: () => "Thesis",
      adapter: stubService<App["vault"]["adapter"]>("Adapter", {
        read: (path: string) => {
          touched.push(path);
          return Promise.resolve(files.get(path)!);
        },
        write: (path: string, text: string) => {
          touched.push(path);
          files.set(path, text);
          return Promise.resolve();
        },
      }),
    }),
    plugins: stubService<App["plugins"]>("Plugins", {
      loadManifest: () => Promise.resolve(),
    }),
  } satisfies Partial<App>;
  const manifestVersion = () =>
    (JSON.parse(files.get(`${DIR}/manifest.json`)!) as { version: string })
      .version;
  return { app, files, storage, touched, manifestVersion };
}

function entryInWindow(
  scriptFills: Record<string, unknown>,
  {
    build = RELEASE,
    manifest = RELEASE.version,
    listed = true,
    app = {},
    shell,
  }: {
    build?: PluginBuild;
    manifest?: string;
    listed?: boolean;
    app?: Partial<App>;
    shell?: StartedShell;
  } = {},
) {
  const appended = Promise.withResolvers<() => void>();
  const window = {};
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
  const start = () => Promise.resolve(shell);
  const load = vi.fn(() => Promise.resolve(start));
  const belowFloor = vi.fn(() => Promise.resolve(start));
  const Entry = shellEntry(
    {
      build,
      listed,
      minimum: MINIMUM,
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
      loadLocalStorage: () => null,
      saveLocalStorage: () => {},
      ...app,
    }),
    stubService<PluginManifest>("PluginManifest", {
      id: "zotlit",
      name: "ZotLit",
      version: manifest,
      dir: DIR,
    }),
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

const FILLED = { Temporal: {} };

it.each([
  ["desktop", "43.0.0"],
  ["desktop", "45.3.4"],
  ["android", "149"],
  ["android", "158"],
  ["ios", "26.2"],
  ["ios", "26.10"],
  ["ios", "27.3.1"],
] as const)("starts on %s %s", async (system, version) => {
  runOn(system, version);
  const { plugin, load, belowFloor } = entryInWindow({});
  Object.assign(window, FILLED);
  await plugin.onload();
  expect(load).toHaveBeenCalledOnce();
  expect(belowFloor).not.toHaveBeenCalled();
});

it.each([
  ["desktop", "42.11.18"],
  ["android", "148"],
  ["ios", "26.1.1"],
  ["ios", null],
] as const)(
  "does not start on %s %s, whatever APIs the window has",
  async (system, version) => {
    runOn(system, version);
    const { plugin, load, belowFloor } = entryInWindow({});
    Object.assign(window, FILLED);
    await plugin.onload();
    expect(load).not.toHaveBeenCalled();
    expect(belowFloor).toHaveBeenCalledOnce();
  },
);

it.each([
  ["has started", { services: {}, runCli: vi.fn(), unload: vi.fn() }, 1],
  ["stops before it starts", undefined, 0],
] as const)(
  "measures onload to usable only when the shell %s",
  async (_, shell, measures) => {
    performance.clearMeasures();
    const { plugin } = entryInWindow(FILLED, { shell });
    Object.assign(window, FILLED);
    await plugin.onload();
    expect(performance.getEntriesByName(usableMeasure("zotlit"))).toHaveLength(
      measures,
    );
  },
);

it("starts neither body where the manifest names a newer version than the build", async () => {
  const { plugin, load, belowFloor } = entryInWindow(FILLED, {
    manifest: "2.2.7",
  });
  Object.assign(window, FILLED);
  const shown = Notice.instances.length;
  await plugin.onload();
  expect(load).not.toHaveBeenCalled();
  expect(belowFloor).not.toHaveBeenCalled();
  expect(Notice.instances).toHaveLength(shown + 1);
  expect(Notice.instances[shown]!.buttons.map(({ text }) => text)).toEqual([
    "Repair",
  ]);
});

it("starts a build that is newer than its manifest", async () => {
  const { plugin, load } = entryInWindow(FILLED, {
    build: { version: "2.2.7", development: false },
    manifest: "2.2.6",
  });
  Object.assign(window, FILLED);
  await plugin.onload();
  expect(load).toHaveBeenCalledOnce();
});

it("starts a development build whatever version its manifest names", async () => {
  const { plugin, load } = entryInWindow(FILLED, {
    build: { version: "2.2.6", development: true },
    manifest: "2.2.7-dev",
  });
  Object.assign(window, FILLED);
  await plugin.onload();
  expect(load).toHaveBeenCalledOnce();
});

async function startOn(
  vault: ReturnType<typeof device>,
  build: PluginBuild,
  listed = true,
) {
  const { plugin, load } = entryInWindow(FILLED, {
    build,
    manifest: vault.manifestVersion(),
    listed,
    app: vault.app,
  });
  Object.assign(window, FILLED, { open: vi.fn() });
  const shown = Notice.instances.length;
  await plugin.onload();
  const notice = Notice.instances[shown];
  return {
    started: () => load.mock.calls.length > 0,
    buttons: notice?.buttons.map(({ text }) => text) ?? [],
  };
}

const outcome = async (
  ...args: Parameters<typeof startOn>
): Promise<{ started: boolean; buttons: string[] }> => {
  const { started, buttons } = await startOn(...args);
  return { started: started(), buttons };
};

function select(label: string) {
  Notice.instances
    .at(-1)!
    .buttons.find(({ text }) => text === label)!
    .callback(stubService<MouseEvent>("MouseEvent", {}));
}

async function selectRepair(vault: ReturnType<typeof device>) {
  select("Repair");
  await vi.waitFor(() => {
    expect(vault.touched).toContain(`${DIR}/manifest.json`);
  });
}

it("keeps a build stopped after a Repair with no Update, until the build reaches the version that the manifest named", async () => {
  const vault = device("2.2.7");
  const older = { version: "2.2.6", development: false };
  expect(await outcome(vault, older)).toEqual({
    started: false,
    buttons: ["Repair"],
  });
  await selectRepair(vault);
  expect(vault.manifestVersion()).toBe("2.2.6");
  await vi.waitFor(() => {
    expect(window.open).toHaveBeenCalledWith(
      "obsidian://show-plugin?vault=Thesis&id=zotlit",
    );
  });
  expect(Notice.instances.at(-1)!.buttons.map(({ text }) => text)).toEqual([
    "Open plugin page",
    "Start anyway",
  ]);

  expect(await outcome(vault, older)).toEqual({
    started: false,
    buttons: ["Open plugin page", "Start anyway"],
  });
  expect(await outcome(vault, older)).toMatchObject({ started: false });
  expect(vault.files.get(`${DIR}/data.json`)).toBe(DATA);
  expect(vault.touched).not.toContain(`${DIR}/data.json`);

  vault.files.set(
    `${DIR}/manifest.json`,
    JSON.stringify({ id: "zotlit", version: "2.2.7" }),
  );
  expect(
    await outcome(vault, { version: "2.2.7", development: false }),
  ).toMatchObject({ started: true });
  expect(vault.storage.size).toBe(0);
});

it("sends a beta build to BRAT after a Repair", async () => {
  const vault = device("1.0.0-beta.1");
  const older = { version: "1.0.0-beta.0", development: false };
  await startOn(vault, older);
  await selectRepair(vault);
  const held = await startOn(vault, older);
  expect([held.started(), held.buttons]).toEqual([false, ["Start anyway"]]);
  expect(vault.touched).not.toContain(`${DIR}/data.json`);
});

it("sends a release build to BRAT where Repair recorded a beta that the directory does not list", async () => {
  const vault = device("2.3.0-beta.1");
  const stable = { version: "2.2.7", development: false };
  await startOn(vault, stable);
  await selectRepair(vault);
  await vi.waitFor(() => {
    expect(Notice.instances.at(-1)!.buttons.map(({ text }) => text)).toEqual([
      "Start anyway",
    ]);
  });
  expect(window.open).not.toHaveBeenCalled();
  const held = await startOn(vault, stable);
  expect([held.started(), held.buttons]).toEqual([false, ["Start anyway"]]);
});

it("sends a plugin that the directory does not list to BRAT at a release version", async () => {
  const vault = device("1.0.1");
  const reader = { version: "1.0.0", development: false };
  await startOn(vault, reader, false);
  await selectRepair(vault);
  const held = await startOn(vault, reader, false);
  expect([held.started(), held.buttons]).toEqual([false, ["Start anyway"]]);
});

async function heldAfterRepair() {
  const vault = device("2.3.0-beta.1");
  const stable = { version: "2.2.7", development: false };
  await startOn(vault, stable);
  await selectRepair(vault);
  return { vault, held: await startOn(vault, stable) };
}

it("starts the held build after Start anyway is confirmed, and forgets the record", async () => {
  const { vault, held } = await heldAfterRepair();
  vi.stubGlobal("MouseEvent", Event);
  using _confirm = answerConfirmation(true);
  select("Start anyway");
  await vi.waitFor(() => {
    expect(held.started()).toBe(true);
  });
  expect(vault.storage.size).toBe(0);
});

it("keeps the held build stopped when Start anyway is cancelled", async () => {
  const { vault, held } = await heldAfterRepair();
  using confirm = answerConfirmation(false);
  const shown = Notice.instances.length;
  select("Start anyway");
  await vi.waitFor(() => {
    expect(Notice.instances).toHaveLength(shown + 1);
  });
  expect(confirm.opened).toHaveBeenCalledOnce();
  expect(held.started()).toBe(false);
  expect(Notice.instances[shown]!.buttons.map(({ text }) => text)).toEqual([
    "Start anyway",
  ]);
  expect(vault.storage.get("zotlit-repaired-from")).toBe("2.3.0-beta.1");
  expect(vault.files.get(`${DIR}/data.json`)).toBe(DATA);
  expect(vault.touched).not.toContain(`${DIR}/data.json`);
});

it("shows the held notice again after Open plugin page, once", async () => {
  const vault = device("2.2.7");
  const older = { version: "2.2.6", development: false };
  await startOn(vault, older);
  await selectRepair(vault);
  const held = await startOn(vault, older);
  const from = Notice.instances.length - 1;
  const clicked = Notice.instances[from]!;
  const open = clicked.buttons.find(({ text }) => text === "Open plugin page")!;
  open.callback(stubService<MouseEvent>("MouseEvent", {}));
  open.callback(stubService<MouseEvent>("MouseEvent", {}));

  expect(window.open).toHaveBeenCalledWith(
    "obsidian://show-plugin?vault=Thesis&id=zotlit",
  );
  await vi.waitFor(() => {
    const shown = Notice.instances.slice(from).filter(({ hidden }) => !hidden);
    expect(shown.map(({ buttons }) => buttons.map(({ text }) => text))).toEqual(
      [["Open plugin page", "Start anyway"]],
    );
  });
  expect(held.started()).toBe(false);
});

const REFUSED = "EACCES: permission denied, open 'manifest.json'";

it.each<
  [
    string,
    (app: ReturnType<typeof device>["app"], fails: () => boolean) => void,
  ]
>([
  [
    "write of the manifest",
    ({ vault: { adapter } }, fails) => {
      const write = adapter.write.bind(adapter);
      adapter.write = (...args) =>
        fails() ? Promise.reject(new Error(REFUSED)) : write(...args);
    },
  ],
  [
    "read of the new manifest",
    ({ plugins }, fails) => {
      plugins.loadManifest = () =>
        fails() ? Promise.reject(new Error(REFUSED)) : Promise.resolve();
    },
  ],
])(
  "keeps a notice through a Repair whose %s fails, gives the reason, and lets the user repair again",
  async (_, refuse) => {
    const vault = device("2.2.7");
    const refusal = { on: true };
    refuse(vault.app, () => refusal.on);
    const from = Notice.instances.length;
    const visible = () =>
      Notice.instances
        .slice(from)
        .filter(({ hidden }) => !hidden)
        .map(({ message, buttons }) => ({
          reason: typeof message === "string" && message.includes(REFUSED),
          buttons: buttons.map(({ text }) => text),
        }));
    const held = await startOn(vault, { version: "2.2.6", development: false });

    select("Repair");
    expect(visible()).toEqual([{ reason: false, buttons: [] }]);
    await vi.waitFor(() => {
      expect(visible()).toEqual([{ reason: true, buttons: ["Repair"] }]);
    });
    expect(window.open).not.toHaveBeenCalled();

    refusal.on = false;
    select("Repair");
    await vi.waitFor(() => {
      expect(visible()).toEqual([
        { reason: false, buttons: ["Open plugin page", "Start anyway"] },
      ]);
    });
    expect(vault.manifestVersion()).toBe("2.2.6");
    expect(held.started()).toBe(false);
  },
);
