import type {
  CliData,
  ObsidianProtocolData,
  ObsidianProtocolHandler,
  Plugin,
} from "obsidian";

import type {
  CliCommand,
  CliCommandHandler,
  CliHost,
} from "@zotlit/obsidian-kit/cli-command.ts";
import {
  handlerCheckedFlags,
  printableCliHandler,
} from "@zotlit/obsidian-kit/cli-rejection.ts";
import type { RunningVersion } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";

import { fillWindow } from "./floor.ts";
import type { HostFloor } from "./host-version.ts";
import { hostVersion, isAtFloor } from "./host-version.ts";
import { UnloadAwarePlugin } from "./lifecycle.ts";
import type { PluginBuild } from "./plugin-version.ts";
import { repairedFromKey, versionCheck } from "./plugin-version.ts";
import { markOnload, measureUsable } from "./startup-marks.ts";

export type ShellEntryPlugin = UnloadAwarePlugin & CliHost & RunningVersion;

export interface StartedShell {
  readonly services: unknown;
  /** The started body wraps the raw parameters in a `CliInput`, so the entry stays free of Effect. */
  readonly runCli: (
    handler: CliCommandHandler,
    params: CliData,
  ) => Promise<string>;
  readonly unload: () => void;
}

export type StartShell = (
  plugin: ShellEntryPlugin,
) => Promise<StartedShell | undefined>;

export type ShellStartTime = "onload" | "layout-ready";

/** `load` gives the body once the host is known to be at `minimum` and `piece` has filled the `floor` APIs that the window lacks. Otherwise `belowFloor` stands in. A release `build` older than the manifest, or than the version that a Repair recorded, starts neither until the user starts it anyway. */
export interface ShellBody {
  readonly build: PluginBuild;
  /** Whether the community directory lists the plugin. */
  readonly listed: boolean;
  readonly minimum: HostFloor;
  readonly floor: Floor;
  readonly piece: () => Promise<string>;
  readonly belowFloor: () => Promise<StartShell>;
  readonly load: () => Promise<StartShell>;
}

export function shellEntry(
  body: ShellBody,
  when: ShellStartTime,
  linkActions: readonly string[] = [],
) {
  return class ShellEntry
    extends UnloadAwarePlugin
    implements CliHost, RunningVersion
  {
    static readonly floor = body.floor;
    readonly version = body.build.version;

    #started?: StartedShell;
    readonly #linkHandlers = new Map<string, ObsidianProtocolHandler | null>();
    #heldLinks: ObsidianProtocolData[] = [];

    /**
     * For external scripts and the End-to-end Run, which read it by name through
     * Obsidian eval. It answers only after the start has committed.
     */
    get services(): unknown {
      if (!this.#started) throw new Error("Plugin not loaded");
      return this.#started.services;
    }

    override registerCliHandler(
      ...[command, description, flags, handler]: Parameters<
        Plugin["registerCliHandler"]
      >
    ): void {
      super.registerCliHandler(
        command,
        description,
        handlerCheckedFlags(flags),
        printableCliHandler(handler),
      );
    }

    registerCliCommand(
      name: string,
      { description, flags, handler }: CliCommand,
    ): void {
      this.registerCliHandler(name, description, flags, (params) => {
        if (!this.#started) throw new Error("Plugin not loaded");
        return this.#started.runCli(handler, params);
      });
    }

    override registerObsidianProtocolHandler(
      action: string,
      handler: ObsidianProtocolHandler,
    ): void {
      if (this.#linkHandlers.has(action))
        this.#linkHandlers.set(action, handler);
      else super.registerObsidianProtocolHandler(action, handler);
    }

    override async onload(): Promise<void> {
      markOnload(this.manifest.id);
      await super.onload();
      const repaired = repairedFromKey(this.manifest.id);
      const repairedFrom: unknown = this.app.loadLocalStorage(repaired);
      const check = versionCheck(
        body.build,
        // oxlint-disable-next-line obsidianmd/no-manifest-version -- the check compares the synced manifest with the build
        this.manifest.version,
        repairedFrom,
      );
      if (check.kind === "older" || check.kind === "repaired") {
        // Before any read of data.json, which a newer version wrote.
        const { showVersionMismatch } = await import("./version-mismatch.ts");
        return showVersionMismatch(this, check, {
          listed: body.listed,
          startAnyway: () => {
            this.#begin().catch((error: unknown) =>
              this.#reportUnawaitedStartFailure(error),
            );
          },
        });
      }
      if (repairedFrom !== null) this.app.saveLocalStorage(repaired, null);
      return this.#begin();
    }

    async #begin(): Promise<void> {
      const { workspace } = this.app;
      if (when === "onload" || workspace.layoutReady) return this.#start();
      for (const action of linkActions) {
        this.#linkHandlers.set(action, null);
        super.registerObsidianProtocolHandler(action, (data) => {
          if (this.#started) this.#linkHandlers.get(action)?.(data);
          else this.#heldLinks.push(data);
        });
      }
      workspace.onLayoutReady(() => {
        this.#start().catch((error: unknown) =>
          this.#reportUnawaitedStartFailure(error),
        );
      });
    }

    async #reportUnawaitedStartFailure(error: unknown): Promise<void> {
      const { BaseNotice } = await import("@zotlit/obsidian-kit/notice.ts");
      new BaseNotice(`Failed to load plugin ${this.manifest.name}`);
      // oxlint-disable-next-line effecttsgo/global-console, zotlit-logging/effect-logging-only -- the entry module stays free of Effect
      console.error(`Plugin failure: ${this.manifest.id}`, error);
    }

    async #start(): Promise<void> {
      const ready =
        isAtFloor(await hostVersion(body.minimum)) &&
        (await fillWindow(body.floor, body.piece));
      const start = await (ready ? body.load() : body.belowFloor());
      if (this.unloaded) return;
      this.#started = await start(this);
      if (!this.#started) return;
      measureUsable(this.manifest.id);
      // The links that arrived before the start, in their order.
      const held = this.#heldLinks;
      this.#heldLinks = [];
      for (const data of held) this.#linkHandlers.get(data.action)?.(data);
    }

    override onunload(): void {
      const started = this.#started;
      // Before the asynchronous disposal.
      this.#started = undefined;
      started?.unload();
    }
  };
}
