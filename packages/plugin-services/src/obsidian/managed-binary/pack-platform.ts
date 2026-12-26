import type { PackName } from "#core/managed-binary/resource-pack.ts";
import { Context, Effect, Layer, PubSub, Stream } from "effect";

import { obsidianEvents } from "@zotlit/obsidian-kit/effect-obsidian-events.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { fetchRange } from "@zotlit/resource-pack/fetch-range.ts";
import type { AcceptedEntry, PackPins } from "@zotlit/resource-pack/pins.ts";
import type { ReadRange } from "@zotlit/resource-pack/reader.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import { packNotice } from "./pack-notice.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

export interface PackLocation {
  readonly version: string;
  readonly url: string;
}

export interface ResourcePackHostPorts {
  readonly locate: Effect.Effect<PackLocation | null>;
  open(url: string): ReadRange;
  readonly changes: Stream.Stream<void>;
  notice(status: PackBinaryRefusal): Effect.Effect<void>;
}

export interface ResourcePackPorts extends ResourcePackHostPorts {
  pin(name: string): AcceptedEntry | null;
}

export type ResourcePacks = Readonly<Record<PackName, ResourcePackPorts>>;

export class ResourcePackPlatform extends Context.Service<
  ResourcePackPlatform,
  ResourcePacks
>()("zotlit/managed-binary/ResourcePackPlatform") {}

export function resourcePackPorts(
  host: ResourcePackHostPorts,
  pins: PackPins,
): ResourcePackPorts {
  return {
    ...host,
    pin: (name) => {
      const pin = pins[name];
      return pin ? { name, ...pin } : null;
    },
  };
}

export const layerResourcePackPlatform = Layer.effect(
  ResourcePackPlatform,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    const vault = yield* Vault;
    const events = yield* obsidianEvents<{ changed: [] }>();
    const notices = yield* Effect.context<
      DeviceStorage | Notifier | PluginHost
    >();
    const watch = Effect.fnUntraced(function* (pack: PackName) {
      const manifest = () => app.plugins.manifests[PACKS[pack].id];
      const changed = yield* Effect.acquireRelease(
        PubSub.unbounded<void>(),
        (bus) => PubSub.shutdown(bus),
      );
      let seen = manifest();
      const ports = resourcePackPorts(
        {
          changes: Stream.fromPubSub(changed),
          locate: Effect.gen(function* () {
            const installed = manifest();
            if (!installed?.dir) return null;
            const url = yield* vault.resourcePath(`${installed.dir}/main.js`);
            const query = url.lastIndexOf("?");
            return {
              version: installed.version,
              url: query < 0 ? url : url.slice(0, query),
            };
          }),
          open: (url) => fetchRange(url),
          notice: (status) =>
            packNotice(pack, status).pipe(Effect.provide(notices)),
        },
        __ACCEPTED_BINARIES__,
      );
      const compare = Effect.suspend(() => {
        const next = manifest();
        if (next === seen) return Effect.void;
        seen = next;
        return PubSub.publish(changed, undefined);
      });
      return { ports, compare };
    });
    const core = yield* watch("core");
    const pandoc = yield* watch("pandoc");
    yield* events.on("changed", app.plugins, "changed");
    yield* events
      .consume(() => Effect.andThen(core.compare, pandoc.compare))
      .pipe(Effect.forkScoped({ startImmediately: true }));
    return { core: core.ports, pandoc: pandoc.ports } satisfies ResourcePacks;
  }),
);
