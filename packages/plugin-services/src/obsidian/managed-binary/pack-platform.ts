import type { PackName } from "#core/managed-binary/resource-pack.ts";
import { Context, Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { obsidianListener } from "@zotlit/obsidian-kit/obsidian-event-source.ts";
import { fetchRange } from "@zotlit/resource-pack/fetch-range.ts";
import type { AcceptedEntry, PackPins } from "@zotlit/resource-pack/pins.ts";
import type { ReadRange } from "@zotlit/resource-pack/reader.ts";

import type { PackInstall } from "./pack-install.ts";
import { makePackInstall } from "./pack-install.ts";
import type { PackLocation } from "./pack-location.ts";
import { packLocation } from "./pack-location.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

export interface PackPorts {
  readonly locate: Effect.Effect<PackLocation | null>;
  readonly install: PackInstall;
  open(url: string): ReadRange;
  pin(name: string): AcceptedEntry | null;
}

/** The core pack, which the shell checks before a feature starts. A change of it starts the plugin again. */
export interface CorePackPorts extends PackPorts {
  /** True once an entry of the pack does not read as its pin. */
  readonly damaged: SubscriptionRef.SubscriptionRef<boolean>;
}

/** The Pandoc pack, which the user can install, update and remove while the plugin runs. */
export interface PandocPackPorts extends PackPorts {
  readonly changes: Stream.Stream<void>;
}

export class ResourcePackPlatform extends Context.Service<
  ResourcePackPlatform,
  { readonly core: CorePackPorts; readonly pandoc: PandocPackPorts }
>()("zotlit/managed-binary/ResourcePackPlatform") {}

export const pinIn =
  (pins: PackPins): PackPorts["pin"] =>
  (name) => {
    const pin = pins[name];
    return pin ? { name, ...pin } : null;
  };

export const layerResourcePackPlatform = Layer.effect(
  ResourcePackPlatform,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    const portsOf = Effect.fnUntraced(function* (pack: PackName) {
      return {
        locate: Effect.sync(() => packLocation(app, pack)),
        install: yield* makePackInstall(pack, app.plugins),
        open: (url) => fetchRange(url),
        pin: pinIn(__ACCEPTED_BINARIES__),
      } satisfies PackPorts;
    });
    const core = yield* portsOf("core");
    const pandoc = yield* portsOf("pandoc");
    return ResourcePackPlatform.of({
      core: { ...core, damaged: yield* SubscriptionRef.make(false) },
      pandoc: {
        ...pandoc,
        changes: Stream.callback<void>((queue) => {
          const manifest = () => app.plugins.manifests[PACKS.pandoc.id];
          let seen = manifest();
          return obsidianListener(app.plugins, "changed", () => {
            if (manifest() === seen) return;
            seen = manifest();
            Queue.offerUnsafe(queue, undefined);
          });
        }),
      },
    });
  }),
);
