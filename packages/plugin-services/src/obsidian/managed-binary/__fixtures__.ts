import type { PackName } from "#core/managed-binary/resource-pack.ts";
import { Context, Effect, Layer } from "effect";

import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import type { PackEntryPin, PackPins } from "@zotlit/resource-pack/pins.ts";
import { bytesRange } from "@zotlit/resource-pack/reader.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import type { OldStoreDirectory } from "./old-store-cleanup.ts";
import type { PackBinary, PackBinaryApi } from "./pack-binary.ts";
import { layerPackBinary } from "./pack-binary.ts";
import type { ResourcePackHostPorts } from "./pack-platform.ts";
import { ResourcePackPlatform, resourcePackPorts } from "./pack-platform.ts";

export type PackDevicePorts = ResourcePackHostPorts & {
  readonly pins: PackPins;
};

/** The device of each pack; a pack without one is not installed. */
export type PackDevices = Partial<Record<PackName, PackDevicePorts>>;

const devicePorts = (ports: PackDevicePorts = packDevice(null)) =>
  resourcePackPorts(ports, ports.pins);

export const layerPackDevice = (
  devices: PackDevices,
): Layer.Layer<ResourcePackPlatform> =>
  Layer.succeed(ResourcePackPlatform, {
    core: devicePorts(devices.core),
    pandoc: devicePorts(devices.pandoc),
  });

export function packBinary<Engine extends Disposable | AsyncDisposable>(
  binary: PackBinary<Engine>,
  devices: PackDevices,
) {
  class TestPackBinary extends Context.Service<
    TestPackBinary,
    PackBinaryApi<Engine>
  >()("zotlit/managed-binary/TestPackBinary") {}
  return Layer.build(
    layerPackBinary(TestPackBinary, binary).pipe(
      Layer.provide(layerPackDevice(devices)),
    ),
  ).pipe(Effect.map((context) => Context.get(context, TestPackBinary)));
}

export const PACK_ENTRY_VERSION = "1.0.0";

export async function packFile(
  entries: Readonly<Record<string, Uint8Array<ArrayBuffer>>>,
  compat?: number,
): Promise<Uint8Array<ArrayBuffer>> {
  return writePack({
    compat,
    entries: await Promise.all(
      Object.entries(entries).map(async ([name, bytes]) => ({
        name,
        bytes,
        sha256: await sha256Hex(bytes),
        upstreamVersion: PACK_ENTRY_VERSION,
      })),
    ),
  });
}

export async function acceptedPins(
  entries: Readonly<Record<string, Uint8Array>>,
  version: string = PACK_ENTRY_VERSION,
): Promise<PackPins> {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(entries).map(
        async ([name, bytes]): Promise<readonly [string, PackEntryPin]> => [
          name,
          { version, sha256: await sha256Hex(bytes), tokenizerVersion: 1 },
        ],
      ),
    ),
  );
}

export function packDevice(
  file: Uint8Array | null,
  version = "1.0.0",
  pins: PackPins = {},
): PackDevicePorts & {
  install(file: Uint8Array | null, version?: string): void;
  announce(): void;
} {
  let installed = file && { file, version };
  const reports = testEvent<void>();
  return {
    pins,
    changes: reports.stream,
    announce: () => {
      reports.emit();
    },
    locate: Effect.sync(
      () =>
        installed && {
          version: installed.version,
          url: "app://device/plugins/zotlit-resources/main.js",
        },
    ),
    open: () => (offset, length) => {
      if (!installed) throw new Error("No pack file");
      return bytesRange(installed.file)(offset, length);
    },
    install: (next, nextVersion = version) => {
      installed = next && { file: next, version: nextVersion };
    },
  };
}

export interface OriginFolder {
  [name: string]: OriginFolder | null;
}

function notFound(name: string): DOMException {
  return new DOMException(`No entry named ${name}`, "NotFoundError");
}

export function originFiles(tree: OriginFolder) {
  let refused = false;
  const directory = (folder: OriginFolder): OldStoreDirectory => ({
    getDirectoryHandle: (name) => {
      const entry = folder[name];
      return entry
        ? Promise.resolve(directory(entry))
        : Promise.reject(notFound(name));
    },
    removeEntry: (name, options) => {
      if (refused) {
        refused = false;
        return Promise.reject(
          new DOMException("The entry is in use", "NoModificationAllowedError"),
        );
      }
      if (!(name in folder)) return Promise.reject(notFound(name));
      const entry = folder[name];
      if (entry && Object.keys(entry).length > 0 && !options?.recursive)
        return Promise.reject(
          new DOMException(
            "The folder is not empty",
            "InvalidModificationError",
          ),
        );
      delete folder[name];
      return Promise.resolve();
    },
    keys: () => {
      const names = Object.keys(folder).values();
      return {
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.resolve(names.next()),
        }),
      };
    },
  });
  const paths = (folder: OriginFolder, prefix: string): string[] =>
    Object.entries(folder).flatMap(([name, entry]) => [
      `${prefix}${name}`,
      ...(entry ? paths(entry, `${prefix}${name}/`) : []),
    ]);
  const device = {
    opens: 0,
    open: () => {
      device.opens++;
      return Promise.resolve(directory(tree));
    },
    paths: () => paths(tree, ""),
    refuse: () => {
      refused = true;
    },
  };
  return device;
}
