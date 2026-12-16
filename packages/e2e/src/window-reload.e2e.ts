import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { releaseKeyDescription } from "@zotlit/plugin-shell/core/release-key.ts";
import {
  listObsidianWindows,
  openCdpSession,
  selectWindow,
} from "@zotlit/scripts/obsidian-cdp";

import { prepareRunWindow } from "./background-throttling.ts";
import { reachable, runVaultScript, workspaceRoot } from "./e2e-run-fixture.ts";
import {
  installLaunchLinkPlugin,
  LAUNCH_LINK_ID,
  LAUNCH_LINK_KEY,
  removeLaunchLinkPlugin,
} from "./launch-link.ts";
import { obRun, waitFor } from "./obsidian-cli.ts";
import type { ObsidianContext } from "./page-context.ts";
import type { RenameListener } from "./page-host.ts";
import { registerRunVaultGuard } from "./run-vault-guard.ts";
import { clearVault, e2eVaultDir } from "./vault-script.ts";
import { reloadWindow } from "./window-reload.ts";

declare module "./page-helpers.ts" {
  interface PageScratch {
    oldZotlit?: WeakRef<object>[];
    cutSave?: boolean;
  }
}

const recordRename = async (
  { app, page }: ObsidianContext,
  {
    from,
    to,
    plugins,
    toggle,
  }: {
    from: string;
    to: string;
    plugins: { id: string; releaseKey: string }[];
    toggle: boolean;
  },
) => {
  const listed = () => [...(app.vault._.rename ?? [])];
  if (toggle) {
    await app.vault.create(from, "# Startup order\n");
    for (const { id } of plugins) {
      await app.plugins.disablePlugin(id);
      await app.plugins.enablePlugin(id);
    }
  }
  const file = app.vault.getFileByPath(from)!;
  await page.until(
    `cache of ${from}`,
    () => app.metadataCache.getFileCache(file),
    10000,
  );
  const entries = listed();
  const fns = entries.map((entry) => entry.fn);
  const cached = new Map<RenameListener, boolean>();
  entries.forEach((entry, i) => {
    entry.fn = function (this: unknown, target, ...rest) {
      cached.set(entry, app.metadataCache.getFileCache(target) !== null);
      return fns[i]!.call(this, target, ...rest);
    };
  });
  try {
    await app.vault.rename(file, to);
    await page.until(
      "rename dispatch",
      () => cached.size === entries.length,
      10000,
    );
  } finally {
    entries.forEach((entry, i) => {
      entry.fn = fns[i]!;
    });
  }
  const owned: Record<string, (boolean | undefined)[]> = {};
  for (const { id, releaseKey } of plugins) {
    await app.plugins.disablePlugin(id);
    await Reflect.get(app, Symbol.for(releaseKey));
    const kept = new Set(listed());
    owned[id] = entries
      .filter((entry) => !kept.has(entry))
      .map((entry) => cached.get(entry));
    await app.plugins.enablePlugin(id);
  }
  return owned;
};

describe.skipIf(!reachable)("Window reload", () => {
  const vaultPath = e2eVaultDir(workspaceRoot, "window-reload-vault");
  let vaultId = "";
  registerRunVaultGuard(() => vaultId, { leftovers: false });

  beforeAll(async () => {
    await clearVault(runVaultScript, vaultPath);
    const created = await runVaultScript(["create", vaultPath]);
    vaultId = created.stdout.trim().split("\n")[0]!.trim();
    await prepareRunWindow(vaultId);
  }, 180000);

  afterAll(async () => {
    await runVaultScript(["remove", vaultPath, "--purge"]);
  }, 120000);

  it("reads the current services after a plugin restart in one callback", async () => {
    expect(
      await obRun(vaultId, async ({ app, zotlit }) => {
        const before = zotlit.services;
        await app.plugins.disablePlugin("zotlit");
        await app.plugins.enablePlugin("zotlit");
        return zotlit.services !== before;
      }),
    ).toBe(true);
  });

  it("releases each old plugin instance, class and runtime after a restart, with the console kept, a warning logged with its error, and the New Query button left on a hidden empty tab", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(vaultId, async ({ app, page }) => {
        delete page.scratch.oldZotlit;
        if (!app.plugins.plugins.zotlit)
          await app.plugins.enablePlugin("zotlit");
      });
    });
    const addedExitListeners = await obRun(
      vaultId,
      async ({ app, page, zotlit }, { restarts }) => {
        await using cleanup = new AsyncDisposableStack();
        const exitListeners = process.listenerCount("exit");
        const note = cleanup.adopt(
          await app.vault.create("Restart.md", "# Restart\n"),
          (file) => app.vault.delete(file),
        );
        const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
          leaf.detach(),
        );
        await page.until(
          "the New Query button on the empty tab",
          () =>
            leaf._empty?.actionListEl.querySelector(
              ".zt-empty-state-new-query",
            ) != null,
          10000,
        );
        await leaf.openFile(note);
        const old: WeakRef<object>[] = [];
        for (let i = 0; i < restarts; i++) {
          const shown = new Set(document.querySelectorAll(".notice"));
          app.workspace.protocolHandler.handlers.get("zotlit/show-in-library")!(
            { action: "zotlit/show-in-library", "item-key": "not-a-key" },
          );
          await page.until(
            "the notice of the invalid link, after its warning",
            () =>
              [...document.querySelectorAll(".notice")].some(
                (notice) => !shown.has(notice),
              ),
            10000,
          );
          const plugin = app.plugins.plugins.zotlit!;
          old.push(
            new WeakRef(plugin),
            new WeakRef(plugin.constructor),
            new WeakRef(zotlit.services.runtime),
          );
          await app.plugins.disablePlugin("zotlit");
          await app.plugins.enablePlugin("zotlit");
        }
        page.scratch.oldZotlit = old;
        return process.listenerCount("exit") - exitListeners;
      },
      { restarts: 3 },
      { timeoutMs: 60000 },
    );
    const target = selectWindow(await listObsidianWindows(), {
      vault: vaultId,
    });
    using cdp = await openCdpSession(target.webSocketDebuggerUrl);
    let alive: number | null = null;
    await waitFor(async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      alive = await obRun(
        vaultId,
        ({ page }) =>
          page.scratch.oldZotlit?.filter((ref) => ref.deref() !== undefined)
            .length ?? null,
      );
      return alive === 0;
    });
    expect({ alive, addedExitListeners }).toEqual({
      alive: 0,
      addedExitListeners: 0,
    });
  }, 90000);

  it("reloads when ZotLit is disabled only in memory", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(vaultId, async ({ app }) => {
        if (!app.plugins.plugins.zotlit)
          await app.plugins.enablePlugin("zotlit");
      });
    });
    expect(
      await obRun(vaultId, async ({ app }) => {
        await app.plugins.disablePlugin("zotlit");
        return app.plugins.plugins.zotlit === undefined;
      }),
    ).toBe(true);
    await reloadWindow(vaultId);
    expect(
      await obRun(vaultId, ({ app, page }) => ({
        loaded: app.plugins.plugins.zotlit?._loaded === true,
        reloaded: page.scratch.windowBeforeReload === undefined,
      })),
    ).toEqual({ loaded: true, reloaded: true });
  });

  it("loads ZotLit in startup order, where ZotLit Reader hears a rename before the metadata cache moves the path and ZotLit after it", async () => {
    const plugins = ["zotlit", "zotlit-reader"].map((id) => ({
      id,
      releaseKey: releaseKeyDescription(id),
    }));
    const toggled = await obRun(vaultId, recordRename, {
      from: "startup-order.md",
      to: "startup-order-moved.md",
      plugins,
      toggle: true,
    });
    for (const { id } of plugins) {
      expect(toggled[id]!.length).toBeGreaterThan(0);
      expect(toggled[id]).not.toContain(false);
    }

    await reloadWindow(vaultId);
    const startup = await obRun(vaultId, recordRename, {
      from: "startup-order-moved.md",
      to: "startup-order.md",
      plugins,
      toggle: false,
    });
    expect(startup.zotlit!.length).toBeGreaterThan(0);
    expect(startup.zotlit).not.toContain(false);
    expect(startup["zotlit-reader"]).toContain(false);
  }, 120000);

  it("opens a zotlit/open link that arrives while the database is still opening", async () => {
    const answer = await obRun(
      vaultId,
      async ({ app, zotlit, page }) => {
        const leaf = app.workspace.getLeaf(false);
        await leaf.setViewState({ type: "empty" });
        await app.plugins.disablePlugin("zotlit");
        await app.plugins.enablePlugin("zotlit");
        const s = zotlit.services;
        const atDispatch = s.bridge.runSync(s.zoteroReads.current).state;
        app.workspace.protocolHandler.handlers.get("zotlit/open")!({
          action: "zotlit/open",
          item: "1",
          "source-id": s.bridge.runSync(s.zoteroPref.current).sourceId!,
        });
        const opened = await page.until(
          "the literature note of the link",
          () => app.workspace.getActiveFile()?.path,
          30000,
        );
        return { atDispatch, opened };
      },
      undefined,
      { timeoutMs: 60000 },
    );
    expect(answer.atDispatch).toBe("loading");
    expect(answer.opened).toMatch(/\.md$/);
  }, 120000);

  it("opens the literature note of a zotlit/open link that waits at launch, with no unrecognized action notice", async () => {
    await installLaunchLinkPlugin(vaultPath);
    const original = await obRun(
      vaultId,
      async ({ app, zotlit }, { key, id }) => {
        const leaf = app.workspace.getLeaf(false);
        await leaf.setViewState({ type: "empty" });
        const s = zotlit.services;
        window.localStorage.setItem(
          key,
          JSON.stringify({
            action: "zotlit/open",
            item: "1",
            "source-id": s.bridge.runSync(s.zoteroPref.current).sourceId!,
          }),
        );
        const original = [...app.plugins.enabledPlugins];
        app.plugins.enabledPlugins.clear();
        for (const enabled of [id, ...original])
          app.plugins.enabledPlugins.add(enabled);
        await app.plugins.saveConfig();
        return original;
      },
      { key: LAUNCH_LINK_KEY, id: LAUNCH_LINK_ID },
    );
    try {
      await reloadWindow(vaultId);
      const answer = await obRun(
        vaultId,
        async ({ app, page }, { id }) => {
          const opened = await page
            .until(
              "the literature note of the link",
              () => app.workspace.getActiveFile()?.path,
              30000,
            )
            .catch(() => null);
          const plugin = app.plugins.plugins[id] as
            | { notices: string[] }
            | undefined;
          return {
            opened,
            unrecognized: (plugin?.notices ?? []).filter((text) =>
              text.includes("Unrecognized URI action"),
            ),
          };
        },
        { id: LAUNCH_LINK_ID },
        { timeoutMs: 60000 },
      );
      expect(answer.unrecognized).toEqual([]);
      expect(answer.opened).toMatch(/\.md$/);
    } finally {
      await obRun(
        vaultId,
        async ({ app }, { key, id, original }) => {
          window.localStorage.removeItem(key);
          if (app.plugins.plugins[id]) await app.plugins.disablePlugin(id);
          app.plugins.enabledPlugins.clear();
          for (const enabled of original)
            app.plugins.enabledPlugins.add(enabled);
          await app.plugins.saveConfig();
        },
        { key: LAUNCH_LINK_KEY, id: LAUNCH_LINK_ID, original },
      );
      await removeLaunchLinkPlugin(vaultPath);
    }
  }, 180000);

  it("keeps the last saved settings when a reload cuts the save of data.json", async () => {
    await using cleanup = new AsyncDisposableStack();
    const saved = await obRun(vaultId, async ({ app, zotlit, page }) => {
      const { bridge, settings } = zotlit.services;
      const original = bridge.runSync(settings.current)["zotero.auto-refresh"];
      await bridge.runPromise(
        settings.update({ "zotero.auto-refresh": false }),
      );
      await bridge.runPromise(settings.flush);
      const { adapter } = app.vault;
      const path = `${app.plugins.plugins.zotlit!.manifest.dir}/data.json`;
      const write = adapter.write.bind(adapter);
      adapter.write = async (target, data, options) => {
        if (target !== path) return write(target, data, options);
        await write(target, data.slice(0, data.length >> 1), options);
        page.scratch.cutSave = true;
        return new Promise<never>(() => {});
      };
      await bridge.runPromise(
        settings.update({ "zotero.auto-refresh": true, "log.to-file": true }),
      );
      void bridge.runPromise(settings.flush);
      await page.until(
        "the cut save of data.json",
        () => page.scratch.cutSave,
        10000,
      );
      const text = await adapter.read(path);
      return { original, json: /^\{[\s\S]*\}$/.test(text.trim()) };
    });
    cleanup.defer(async () => {
      await obRun(
        vaultId,
        async ({ app, zotlit }, { original }) => {
          Reflect.deleteProperty(app.vault.adapter, "write");
          const { bridge, settings } = zotlit.services;
          await bridge.runPromise(
            settings.update({
              "zotero.auto-refresh": original,
              "log.to-file": false,
            }),
          );
          await bridge.runPromise(settings.flush);
        },
        { original: saved.original },
      );
    });
    expect(saved.json).toBe(false);

    await reloadWindow(vaultId, undefined, { flushSettings: false });
    const next = await obRun(vaultId, async ({ app, zotlit }) => {
      const { bridge, settings } = zotlit.services;
      const current = bridge.runSync(settings.current);
      const text = await app.vault.adapter.read(
        `${app.plugins.plugins.zotlit!.manifest.dir}/data.json`,
      );
      const stored = (() => {
        try {
          return JSON.parse(text) as Record<string, boolean>;
        } catch {
          return null;
        }
      })();
      return {
        origin: bridge.runSync(settings.hydrationOrigin),
        current: [current["zotero.auto-refresh"], current["log.to-file"]],
        stored: stored && [
          stored["zotero.auto-refresh"],
          stored["log.to-file"],
        ],
      };
    });
    expect({
      ...next,
      kept: [
        [false, false],
        [true, true],
      ].some((value) => value.join() === next.current.join()),
    }).toEqual({
      origin: "current",
      current: next.current,
      stored: next.current,
      kept: true,
    });
  }, 120000);

  it("tells once that the settings could not be saved, and keeps the change in memory", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(vaultId, async ({ app, zotlit }) => {
        Reflect.deleteProperty(app.vault.adapter, "write");
        const { bridge, settings } = zotlit.services;
        await bridge.runPromise(settings.update({ "log.to-file": false }));
        await bridge.runPromise(settings.flush);
      });
    });
    const proof = await obRun(vaultId, async ({ app, zotlit, page }) => {
      const { bridge, settings } = zotlit.services;
      const { adapter } = app.vault;
      const path = `${app.plugins.plugins.zotlit!.manifest.dir}/data.json`;
      const stored = await adapter.read(path);
      const write = adapter.write.bind(adapter);
      adapter.write = async (target, data, options) => {
        if (target.startsWith(path))
          throw new Error("EACCES: permission denied");
        return write(target, data, options);
      };
      const notices = () =>
        page
          .windowDocuments()
          .flatMap((doc) => [...doc.querySelectorAll<HTMLElement>(".notice")])
          .map((notice) => notice.textContent ?? "")
          .filter((text) => text.includes("ZotLit settings"));
      const before = notices();
      const saves: string[] = [];
      for (const value of [true, false, true]) {
        await bridge.runPromise(settings.update({ "log.to-file": value }));
        saves.push(
          await bridge.runPromise(settings.flush).then(
            () => "saved",
            () => "failed",
          ),
        );
      }
      return {
        saves,
        notices: notices().filter((text) => !before.includes(text)),
        inMemory: bridge.runSync(settings.current)["log.to-file"],
        unchanged: (await adapter.read(path)) === stored,
      };
    });
    expect(proof).toEqual({
      saves: ["failed", "failed", "failed"],
      notices: [
        "Could not save the ZotLit settings, so your changes last only until Obsidian closes.",
      ],
      inMemory: true,
      unchanged: true,
    });
  }, 120000);

  it("uses page helpers after reload and on popout elements without helper setup", async () => {
    await reloadWindow(vaultId);
    const proof = await obRun(vaultId, async ({ app, page }) => {
      await using cleanup = new AsyncDisposableStack();
      const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
        leaf.detach(),
      );
      app.workspace.moveLeafToPopout(leaf);
      const popout = await page.until(
        "leaf in the popout",
        () => {
          const doc = leaf.view.containerEl.ownerDocument;
          return doc !== document && doc.defaultView;
        },
        10000,
      );
      await page.activateLeafWindow(leaf);
      const button = popout.document.createElement("button");
      button.textContent = "Test page helper";
      button.style.cssText = "position:fixed;top:40px;left:40px;z-index:10000";
      popout.document.body.append(button);
      cleanup.defer(() => button.remove());
      let clicks = 0;
      button.addEventListener("click", () => {
        clicks++;
      });
      await page.stands(button, "helper test button");
      page.press(button, "helper test button");
      return {
        reloaded: page.scratch.windowBeforeReload === undefined,
        popoutDocument: page.windowDocuments().includes(popout.document),
        clicked: clicks,
        evalInMainWindow: window !== popout,
        popoutActive: activeWindow === popout,
      };
    });
    expect(proof).toEqual({
      reloaded: true,
      popoutDocument: true,
      clicked: 1,
      evalInMainWindow: true,
      popoutActive: true,
    });
  }, 120000);
});

describe.skipIf(!reachable)("Plugin start-up", () => {
  const vaultPath = e2eVaultDir(workspaceRoot, "plugin-startup-vault");
  let vaultId = "";
  registerRunVaultGuard(() => vaultId, { leftovers: false });

  beforeAll(async () => {
    await clearVault(runVaultScript, vaultPath);
    const created = await runVaultScript([
      "create",
      vaultPath,
      "--plugins=zotlit",
    ]);
    vaultId = created.stdout.trim().split("\n")[0]!.trim();
    await prepareRunWindow(vaultId);
  }, 180000);

  afterAll(async () => {
    await runVaultScript(["remove", vaultPath, "--purge"]);
  }, 120000);

  it("releases a start-up that a disable interrupts, so the next enable starts", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(vaultId, async ({ app }) => {
        if (!app.plugins.plugins.zotlit)
          await app.plugins.enablePlugin("zotlit");
      });
    });
    const proof = await obRun(
      vaultId,
      async ({ app, zotlit, page }) => {
        const { bridge, localServer } = zotlit.services;
        const port = bridge.runSync(localServer.effectivePort);
        const NativeWorker = window.Worker;
        const databaseWorkers = new Set<Worker>();
        window.Worker = class extends NativeWorker {
          constructor(url: string | URL, options?: WorkerOptions) {
            super(url, options);
            if (options?.name === "zotlit-zotero-reads")
              databaseWorkers.add(this);
          }
          override terminate() {
            databaseWorkers.delete(this);
            super.terminate();
          }
        };
        try {
          const registered = () => ({
            commands: Object.keys(app.commands.commands).filter((id) =>
              id.startsWith("zotlit:"),
            ).length,
            cli: [...app.cli.handlers.keys()].filter((name) =>
              name.startsWith("zotlit:"),
            ).length,
            protocol: [...app.workspace.protocolHandler.handlers.keys()].filter(
              (action) => action.startsWith("zotlit"),
            ).length,
            views: Object.keys(app.viewRegistry.viewByType).filter((type) =>
              type.startsWith("zotlit"),
            ).length,
            liveUpdates: process._getActiveHandles().filter((handle) => {
              const server = handle as {
                listening?: boolean;
                address?: () => { port: number } | string | null;
              };
              const address = server.listening ? server.address?.() : null;
              return typeof address === "object" && address?.port === port;
            }).length,
            databaseWorkers: databaseWorkers.size,
          });
          const started = () => {
            try {
              return app.plugins.plugins.zotlit?.services !== undefined;
            } catch {
              return false;
            }
          };
          await app.plugins.disablePlugin("zotlit");
          const enabling = app.plugins.enablePlugin("zotlit");
          await page.until(
            "onload in progress",
            () => app.plugins.plugins.zotlit?._loaded === true && !started(),
            10000,
          );
          await app.plugins.disablePlugin("zotlit");
          await enabling;
          const afterInterruptedStart = registered();
          await app.plugins.enablePlugin("zotlit");
          return {
            port: typeof port === "number",
            afterInterruptedStart,
            restarted: started(),
            afterRestart: registered(),
          };
        } finally {
          window.Worker = NativeWorker;
        }
      },
      undefined,
      { timeoutMs: 60000 },
    );
    expect(proof).toMatchObject({
      port: true,
      afterInterruptedStart: {
        commands: 0,
        cli: 0,
        protocol: 0,
        views: 0,
        liveUpdates: 0,
        databaseWorkers: 0,
      },
      restarted: true,
      afterRestart: { liveUpdates: 1, databaseWorkers: 1 },
    });
  }, 120000);

  it("starts a new instance only after the old one has released its commands, zotlit:* names and port", async () => {
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(async () => {
      await obRun(vaultId, async ({ app }) => {
        if (!app.plugins.plugins.zotlit)
          await app.plugins.enablePlugin("zotlit");
      });
    });
    cleanup.defer(async () => {
      await obRun(vaultId, ({ app }) => {
        Reflect.deleteProperty(app.vault.adapter, "read");
      });
    });
    const proof = await obRun(
      vaultId,
      async ({ app, zotlit, page }, { releaseKey }) => {
        const { bridge, localServer } = zotlit.services;
        const port = bridge.runSync(localServer.effectivePort);
        const commandIds = () =>
          Object.keys(app.commands.commands).filter((id) =>
            id.startsWith("zotlit:"),
          );
        const cliNames = () =>
          [...app.cli.handlers.keys()].filter((name) =>
            name.startsWith("zotlit:"),
          );
        const serverPorts = () =>
          process._getActiveHandles().flatMap((handle) => {
            const server = handle as {
              listening?: boolean;
              address?: () => { port: number } | string | null;
            };
            const address = server.listening ? server.address?.() : null;
            return typeof address === "object" && address ? [address.port] : [];
          });
        const failureNotices = () =>
          page
            .windowDocuments()
            .flatMap((doc) => [...doc.querySelectorAll<HTMLElement>(".notice")])
            .map((notice) => notice.textContent ?? "")
            .filter((text) => text.toLowerCase().includes("zotlit"));
        const started = () => {
          try {
            return app.plugins.plugins.zotlit?.services !== undefined;
          } catch {
            return false;
          }
        };
        const before = {
          commands: commandIds(),
          cli: cliNames(),
          servers: serverPorts().toSorted((a, b) => a - b),
        };
        const noticesBefore = new Set(failureNotices());
        const { adapter } = app.vault;
        const read = adapter.read.bind(adapter);
        const dataPath = `${app.vault.configDir}/plugins/zotlit/data.json`;
        try {
          await app.plugins.disablePlugin("zotlit");
          const releaseBefore: unknown = Reflect.get(
            app,
            Symbol.for(releaseKey),
          );
          let reads = 0;
          adapter.read = async (path) => {
            if (path === dataPath && ++reads === 1) {
              const oldInstance = app.plugins.plugins.zotlit;
              await page.until(
                "new instance started, or waiting for the old one",
                () =>
                  app.plugins.plugins.zotlit !== undefined &&
                  app.plugins.plugins.zotlit !== oldInstance &&
                  (started() ||
                    Reflect.get(app, Symbol.for(releaseKey)) !== releaseBefore),
                30000,
              );
            }
            return read(path);
          };
          const oldEnable = app.plugins.enablePlugin("zotlit");
          await page.until(
            "old start-up at its settings read",
            () => app.plugins.plugins.zotlit !== undefined && reads === 1,
            10000,
          );
          await app.plugins.disablePlugin("zotlit");
          await Promise.all([oldEnable, app.plugins.enablePlugin("zotlit")]);
          await page.until("new instance started", started, 30000);
          const now = zotlit.services;
          return {
            port: now.bridge.runSync(now.localServer.effectivePort) === port,
            missingCommands: before.commands.filter(
              (id) => !commandIds().includes(id),
            ),
            missingCli: before.cli.filter((name) => !cliNames().includes(name)),
            servers:
              serverPorts()
                .toSorted((a, b) => a - b)
                .join(",") === before.servers.join(","),
            notices: failureNotices().filter(
              (text) => !noticesBefore.has(text),
            ),
          };
        } finally {
          Reflect.deleteProperty(adapter, "read");
        }
      },
      { releaseKey: releaseKeyDescription("zotlit") },
      { timeoutMs: 90000 },
    );
    expect(proof).toEqual({
      port: true,
      missingCommands: [],
      missingCli: [],
      servers: true,
      notices: [],
    });
  }, 120000);
});
