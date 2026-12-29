import type {
  PackName,
  RequiredPackName,
} from "#core/managed-binary/resource-pack.ts";
import { Context, Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { obsidianListener } from "@zotlit/obsidian-kit/obsidian-event-source.ts";
import { vaultFileRanges } from "@zotlit/obsidian-kit/obsidian-vault-file.ts";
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
  open(path: string): ReadRange;
  pin(name: string): AcceptedEntry | null;
}

export interface RequiredPackPorts extends PackPorts {
  readonly name: string;
  readonly damaged: SubscriptionRef.SubscriptionRef<boolean>;
}

export interface PandocPackPorts extends PackPorts {
  readonly changes: Stream.Stream<void>;
}

export class ResourcePackPlatform extends Context.Service<
  ResourcePackPlatform,
  { readonly required: RequiredPackPorts; readonly pandoc: PandocPackPorts }
>()("zotlit/managed-binary/ResourcePackPlatform") {}

export const pinIn =
  (pins: PackPins): PackPorts["pin"] =>
  (name) => {
    const pin = pins[name];
    return pin ? { name, ...pin } : null;
  };

export const layerResourcePackPlatform = (requiredPack: RequiredPackName) =>
  Layer.effect(
    ResourcePackPlatform,
    Effect.gen(function* () {
      const app = yield* ObsidianApp;
      const portsOf = Effect.fnUntraced(function* (pack: PackName) {
        return {
          locate: Effect.sync(() => packLocation(app, pack)),
          install: yield* makePackInstall(pack, app.plugins),
          open: (path) => vaultFileRanges(app, path),
          pin: pinIn(__ACCEPTED_BINARIES__),
        } satisfies PackPorts;
      });
      const required = yield* portsOf(requiredPack);
      const pandoc = yield* portsOf("pandoc");
      return ResourcePackPlatform.of({
        required: {
          ...required,
          name: PACKS[requiredPack].name,
          damaged: yield* SubscriptionRef.make(false),
        },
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
