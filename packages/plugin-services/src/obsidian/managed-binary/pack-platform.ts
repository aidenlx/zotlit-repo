import type { PackName } from "#core/managed-binary/resource-pack.ts";
import {
  Context,
  Effect,
  Layer,
  PubSub,
  Stream,
  SubscriptionRef,
} from "effect";

import { obsidianEvents } from "@zotlit/obsidian-kit/effect-obsidian-events.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { fetchRange } from "@zotlit/resource-pack/fetch-range.ts";
import type { AcceptedEntry, PackPins } from "@zotlit/resource-pack/pins.ts";
import type { ReadRange } from "@zotlit/resource-pack/reader.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import type { PackInstall } from "./pack-install.ts";
import { makePackInstall } from "./pack-install.ts";
import type { PackLocation } from "./pack-location.ts";
import { packLocation } from "./pack-location.ts";
import { packNotice } from "./pack-notice.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

export interface ResourcePackHostPorts {
  readonly locate: Effect.Effect<PackLocation | null>;
  readonly install: PackInstall;
  open(url: string): ReadRange;
  readonly changes: Stream.Stream<void>;
  notice(status: PackBinaryRefusal): Effect.Effect<void>;
}

export interface ResourcePackPorts extends ResourcePackHostPorts {
  pin(name: string): AcceptedEntry | null;
}

export interface CorePackPorts extends ResourcePackPorts {
  /** True once an entry of the pack does not read as its pin. */
  readonly damaged: SubscriptionRef.SubscriptionRef<boolean>;
}

export interface ResourcePacks {
  readonly core: CorePackPorts;
  readonly pandoc: ResourcePackPorts;
}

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
          locate: Effect.sync(() => packLocation(app, pack)),
          install: yield* makePackInstall(pack, app.plugins),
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
    const damaged = yield* SubscriptionRef.make(false);
    return {
      core: { ...core.ports, damaged },
      pandoc: pandoc.ports,
    } satisfies ResourcePacks;
  }),
);
