import type { PackName } from "#core/managed-binary/resource-pack.ts";
import { Context, Effect, Layer, PubSub, Stream } from "effect";

import { obsidianEvents } from "@zotlit/obsidian-kit/effect-obsidian-events.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import { fetchRange } from "@zotlit/resource-pack/fetch-range.ts";
import type { AcceptedEntry, PackPins } from "@zotlit/resource-pack/pins.ts";
import { readPackEntry } from "@zotlit/resource-pack/reader.ts";
import type { PackRead, ReadRange } from "@zotlit/resource-pack/reader.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

export function openPackPage(pack: PackName): void {
  window.open(showPluginPage(PACKS[pack].id));
}

export interface PackLocation {
  readonly version: string;
  readonly url: string;
}

export interface ResourcePackHostPorts {
  readonly locate: Effect.Effect<PackLocation | null>;
  open(url: string): ReadRange;
  readonly changes: Stream.Stream<void>;
}

export interface ResourcePackPorts {
  readonly locate: Effect.Effect<PackLocation | null>;
  accepts(name: string): Effect.Effect<boolean>;
  accepted(name: string): Effect.Effect<AcceptedEntry>;
  readEntry(location: PackLocation, name: string): Effect.Effect<PackRead>;
  /** Fires when Obsidian installs, updates or removes this pack, for all Managed Binaries that read it. */
  readonly changes: Stream.Stream<void>;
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
  const accepted = (name: string): Effect.Effect<AcceptedEntry> => {
    const pin = pins[name];
    return pin
      ? Effect.succeed({ name, ...pin })
      : cannotFail(
          "A caller reads the accepted hash only of an entry that ZotLit pins",
          name,
        );
  };
  return {
    locate: host.locate,
    accepts: Effect.fn("ResourcePackPlatform.accepts")((name: string) =>
      Effect.succeed(Object.hasOwn(pins, name)),
    ),
    accepted,
    readEntry: Effect.fn("ResourcePackPlatform.readEntry")(
      (location: PackLocation, name: string) =>
        Effect.flatMap(accepted(name), (entry) =>
          Effect.promise(() => readPackEntry(host.open(location.url), entry)),
        ),
    ),
    changes: host.changes,
  };
}

export const layerResourcePackPlatform = Layer.effect(
  ResourcePackPlatform,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    const vault = yield* Vault;
    const events = yield* obsidianEvents<{ changed: [] }>();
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
