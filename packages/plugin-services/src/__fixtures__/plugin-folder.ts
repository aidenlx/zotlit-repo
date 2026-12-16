import type { App, PluginManifest } from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

const dir = ".obsidian/plugins/zotlit";

const notFound = (path: string) =>
  Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
    code: "ENOENT",
  });

/**
 * A plugin folder on a disk, as Obsidian 1.15.1 writes it: `adapter.write`
 * truncates the file and then writes the text (desktop
 * `fs.promises.writeFile`, mobile `Filesystem.writeFile`), and `loadData`
 * and `saveData` are the Plugin methods over `Vault.readJson` and
 * `Vault.writeJson`, which read a file that is not JSON as `undefined` and
 * hide each write error.
 */
export function pluginFolder(files: Record<string, string> = {}) {
  const disk = new Map(Object.entries(files));
  const cuts = new Map<string, { keep: number; stopped: () => void }>();
  const failures = new Map<string, Error>();
  const nameOf = (path: string) => path.slice(dir.length + 1);
  const adapter = {
    read: async (path: string): Promise<string> => {
      const text = disk.get(nameOf(path));
      if (text === undefined) throw notFound(path);
      return text;
    },
    write: async (path: string, text: string): Promise<void> => {
      const name = nameOf(path);
      const failure = failures.get(name);
      if (failure) {
        failures.delete(name);
        throw failure;
      }
      const cut = cuts.get(name);
      if (!cut) {
        disk.set(name, text);
        return;
      }
      cuts.delete(name);
      disk.set(name, text.slice(0, cut.keep));
      cut.stopped();
      return new Promise<never>(() => {});
    },
  };
  const dataPath = `${dir}/data.json`;
  return {
    /** The text of each file in the folder, by name. */
    files: disk,
    /** The next write of the file keeps the first `keep` characters and never settles, as when a reload or a crash ends the window during the write. Resolves when that write stops. */
    cutNextWrite(name: string, keep: number): Promise<void> {
      const { promise, resolve } = Promise.withResolvers<void>();
      cuts.set(name, { keep, stopped: resolve });
      return promise;
    },
    /** The next write of the file fails before it changes the file. */
    failNextWrite(name: string, error: Error): void {
      failures.set(name, error);
    },
    /** The plugin of one window. A reload starts a new window, and the writes of the old one never settle. */
    session() {
      const app = stubService<App>("App", {
        vault: stubService<App["vault"]>("Vault", {
          configDir: ".obsidian",
          adapter: stubService<App["vault"]["adapter"]>("DataAdapter", adapter),
        }),
      });
      const manifest = stubService<PluginManifest>("PluginManifest", {
        id: "zotlit",
        dir,
      });
      return {
        app,
        manifest,
        async loadData(): Promise<unknown> {
          try {
            return JSON.parse(await adapter.read(dataPath));
          } catch (error) {
            if ((error as { code?: unknown }).code === "ENOENT") return null;
            return undefined;
          }
        },
        async saveData(data: unknown): Promise<void> {
          await adapter
            .write(dataPath, JSON.stringify(data, undefined, 2))
            .catch(() => undefined);
        },
      };
    },
  };
}
