import type { App, DataAdapter, PluginManifest, SettingTab } from "obsidian";
import { Events } from "obsidian";
import { vi } from "vitest";

import type { CliCommand, CliHost } from "@zotlit/obsidian-kit/cli-command.ts";
import { Notice } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { RunningVersion } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { PackRelease } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { RESOURCE_PACK_ID } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";

import type { StartedShell, StartShell } from "#obsidian/entry.ts";
import { UnloadAwarePlugin } from "#obsidian/lifecycle.ts";

export const DIR = ".obsidian/plugins";

/** One plugin of the vault, with what its build defines. */
export interface VaultPlugin {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly start: StartShell;
  readonly pack: PackRelease;
  readonly pins: typeof __ACCEPTED_BINARIES__;
}

class ShellPlugin extends UnloadAwarePlugin implements CliHost, RunningVersion {
  readonly version = this.manifest.version;
  started: StartedShell | undefined;
  registerCliCommand(_name: string, _command: CliCommand): void {}
  addSettingTab(): void {}
  override registerObsidianProtocolHandler(): void {}
  override onunload(): void {
    this.started?.unload();
  }
}

type Download = (version: string) => Promise<Uint8Array<ArrayBuffer> | null>;

/**
 * The Obsidian window of one vault, with the plugin files on a disk in memory.
 * `app.plugins` installs, enables and disables a plugin in the order of Obsidian
 * 1.16.2 (app.js 139456, 139339, 139343, 139040), and closes the settings tab of
 * a plugin that it disables (177831). `download` answers for a GitHub
 * release: the main.js, or null for a failure.
 */
export function vaultWindow(download: Download) {
  const files = new Map<string, string | Uint8Array<ArrayBuffer>>();
  const storage = new Map<string, unknown>();
  const plugins = new Map<string, VaultPlugin>();
  const enabled = new Map<string, ShellPlugin>();
  const events = new Events();
  const installs: { readonly repo: string; readonly version: string }[] = [];
  const running = new Set<Promise<unknown>>();
  const track = <A>(work: Promise<A>): Promise<A> => {
    running.add(work);
    void work.finally(() => running.delete(work)).catch(() => {});
    return work;
  };
  const didChange = () =>
    void track(
      new Promise<void>((resolve) =>
        setTimeout(() => {
          events.trigger("changed");
          resolve();
        }, 0),
      ),
    );

  const adapter = {
    exists: async (path: string) => files.has(path),
    read: async (path: string) => {
      const text = files.get(path);
      if (typeof text !== "string")
        throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return text;
    },
    write: async (path: string, text: string) => void files.set(path, text),
    getResourcePath: (path: string) => `app://test/${path}?1`,
  };
  const manifests: Record<string, PluginManifest> = {};
  const loadManifest = (id: string, version: string) => {
    manifests[id] = {
      id,
      name: id,
      version,
      minAppVersion: "1.16.2",
      author: "",
      description: "",
      dir: `${DIR}/${id}`,
    };
  };

  const install = async (repo: string, version: string, id: string) => {
    installs.push({ repo, version });
    const main = await download(version);
    if (main === null) return false;
    files.set(`${DIR}/${id}/main.js`, main);
    loadManifest(id, version);
    didChange();
    return true;
  };
  // The plugins of the test share the globals that a build defines, so one starts at a time.
  let lastStart: Promise<unknown> = Promise.resolve();
  const enable = async (id: string) => {
    const { start, pack, pins, version, name } = plugins.get(id)!;
    vi.stubGlobal("__PACK_RELEASES__", { core: pack });
    vi.stubGlobal("__ACCEPTED_BINARIES__", pins);
    const plugin = new ShellPlugin(app, { ...manifests[id]!, name, version });
    plugin.load();
    enabled.set(id, plugin);
    plugin.started = await start(plugin);
    didChange();
    return true;
  };
  const appPlugins = Object.assign(events, {
    plugins: {},
    enabledPlugins: new Set<string>(),
    manifests,
    loadManifest: () => Promise.resolve(),
    installPlugin: (
      repo: string,
      version: string,
      { id }: Pick<PluginManifest, "id">,
    ) => track(install(repo, version, id)),
    disablePlugin: async (id: string) => {
      enabled.get(id)?.unload();
      enabled.delete(id);
      if (setting.activeTab?.id === id) setting.activeTab = null;
      didChange();
    },
    enablePlugin: (id: string) => {
      const started = lastStart.then(() => enable(id));
      lastStart = started;
      return track(started);
    },
  });
  const setting: App["setting"] = stubService<App["setting"]>("SettingsModal", {
    isOpen: false,
    activeTab: null,
    openTabById: (id) => {
      setting.activeTab = stubService<SettingTab>("SettingTab", { id });
      return setting.activeTab;
    },
    removeSettingTab: () => {},
  });
  const vault = stubService<App["vault"]>("Vault", {
    configDir: ".obsidian",
    getName: () => "Thesis",
    on: () => ({}),
    offref: () => {},
    adapter: stubService<DataAdapter>("DataAdapter", adapter),
  });
  const app = stubService<App>("App", {
    appId: "vault",
    vault,
    workspace: Object.assign(new Events() as App["workspace"], {
      onLayoutReady: () => {},
    }),
    metadataCache: new Events() as App["metadataCache"],
    fileManager: stubService<App["fileManager"]>("FileManager", {}),
    setting,
    loadLocalStorage: (key: string): unknown => storage.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) =>
      void storage.set(key, value),
    plugins: appPlugins,
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.startsWith("data:"))
      return new Response(Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
    const main = files.get(url.slice("app://test/".length));
    if (main === undefined) return new Response(null, { status: 404 });
    const [from, to] = new Headers(init.headers)
      .get("Range")!
      .slice("bytes=".length)
      .split("-")
      .map(Number);
    return new Response(Buffer.from(main).subarray(from, to! + 1), {
      status: 206,
    });
  });

  return {
    app,
    setting,
    files,
    installs,
    /** The button of each notice on the screen, by the plugin that shows it. */
    prompts: () =>
      Notice.instances
        .filter((notice) => !notice.hidden && notice.buttons.length > 0)
        .map(({ buttons }) => () =>
          buttons[0]!.callback(new MouseEvent("click")),
        ),
    /** Resolves when no install, start or stop of a plugin runs, and each `changed` event is sent. */
    async quiet(): Promise<void> {
      while (running.size > 0) await Promise.allSettled(running);
    },
    /** Starts the plugins in order, after the manifest of each one is there. */
    async enable(...added: VaultPlugin[]): Promise<void> {
      for (const plugin of added) {
        plugins.set(plugin.id, plugin);
        loadManifest(plugin.id, plugin.version);
        appPlugins.enabledPlugins.add(plugin.id);
      }
      for (const { id } of added) await appPlugins.enablePlugin(id);
    },
    putPack(version: string, main: Uint8Array<ArrayBuffer>): void {
      files.set(`${DIR}/${RESOURCE_PACK_ID}/main.js`, main);
      loadManifest(RESOURCE_PACK_ID, version);
      didChange();
    },
    removePack(): void {
      files.delete(`${DIR}/${RESOURCE_PACK_ID}/main.js`);
      delete manifests[RESOURCE_PACK_ID];
      didChange();
    },
    announce: didChange,
    unloadAll(): void {
      for (const plugin of enabled.values()) plugin.unload();
      enabled.clear();
    },
  };
}
