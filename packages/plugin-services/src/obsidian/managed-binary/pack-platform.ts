import type { PackName } from "#core/managed-binary/resource-pack.ts";
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect";

import { obsidianEvents } from "@zotlit/obsidian-kit/effect-obsidian-events.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { fetchRange } from "@zotlit/resource-pack/fetch-range.ts";
import type { AcceptedEntry, PackPins } from "@zotlit/resource-pack/pins.ts";
import { readPackEntry } from "@zotlit/resource-pack/reader.ts";
import type { PackRead, ReadRange } from "@zotlit/resource-pack/reader.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import type {
  PackBinaryRefusal,
  PackBinaryStatus,
} from "@zotlit/resource-pack/status.ts";
import { refusalStatus } from "@zotlit/resource-pack/status.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { PackBinaryRefusalSchema } from "@zotlit/zotero-reads/contract/rpc.ts";

import { packNotice } from "./pack-notice.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

/** The Resource Pack gave no worker script or Lua filter. */
export class PackScriptRefused extends Schema.TaggedError<
  PackScriptRefused,
  { readonly brand: unique symbol }
>()("PackScriptRefused", {
  entry: Schema.String,
  status: PackBinaryRefusalSchema,
}) {
  override get message(): string {
    return `The Resource Pack gave no ${this.entry}: ${this.status.kind}`;
  }
}

export interface PackLocation {
  readonly version: string;
  readonly url: string;
}

export interface ResourcePackHostPorts {
  readonly locate: Effect.Effect<PackLocation | null>;
  open(url: string): ReadRange;
  readonly changes: Stream.Stream<void>;
  /** Tells the user about the pack, one time per vault for each status. */
  notice(status: PackBinaryStatus): Effect.Effect<void>;
}

export interface ResourcePackPorts extends ResourcePackHostPorts {
  /** The entry that this build of ZotLit accepts under the name. */
  pin(name: string): AcceptedEntry | null;
  accepts(name: string): Effect.Effect<boolean>;
  accepted(name: string): Effect.Effect<AcceptedEntry>;
  readEntry(location: PackLocation, name: string): Effect.Effect<PackRead>;
  readScript(script: PackScript): Effect.Effect<Blob, PackScriptRefused>;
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
    ...host,
    pin: (name) => {
      const pin = pins[name];
      return pin ? { name, ...pin } : null;
    },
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
    readScript: Effect.fn("ResourcePackPlatform.readScript")(function* (
      script: PackScript,
    ) {
      const blob = (part: BlobPart) =>
        new Blob([part], { type: "text/javascript" });
      if (script.kind === "inline") return blob(script.text);
      const { entry } = script;
      const refuse = (status: PackBinaryRefusal) =>
        PackScriptRefused.make({ entry: entry.name, status });
      const location = yield* host.locate;
      if (!location) return yield* refuse({ kind: "pack-absent" });
      const read = yield* Effect.promise(() =>
        readPackEntry(host.open(location.url), entry),
      );
      if (!read.ok) return yield* refuse(refusalStatus(read.failure));
      return blob(read.bytes);
    }),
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
