import { it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { expect } from "vitest";

import type { PackScript } from "@zotlit/resource-pack/script.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import { layerPackDevice, packDevice } from "./__fixtures__.ts";
import { ResourcePackPlatform } from "./pack-platform.ts";

const NAME = "zotero-reads-worker";
const TEXT = new TextEncoder().encode("(() => {postMessage(1)})();\n");

const packWith = async (bytes: Uint8Array<ArrayBuffer>, version: string) =>
  writePack({
    entries: [
      {
        name: NAME,
        bytes,
        sha256: await sha256Hex(bytes),
        upstreamVersion: version,
      },
    ],
  });

const script = async (version: string): Promise<PackScript> => ({
  kind: "pack",
  entry: { name: NAME, version, sha256: await sha256Hex(TEXT) },
});

const readScript = (file: Uint8Array | null, accepted: PackScript) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      layerPackDevice({ core: packDevice(file) }),
    );
    const pack = Context.get(context, ResourcePackPlatform).core;
    return yield* pack.readScript(accepted).pipe(
      Effect.flatMap((blob) => Effect.promise(() => blob.text())),
      Effect.catchTag("PackScriptRefused", (refused) =>
        Effect.succeed(refused.status),
      ),
    );
  });

it.effect("gives the text of an inline script, with no pack", () =>
  Effect.gen(function* () {
    const text = yield* readScript(null, { kind: "inline", text: "inline" });
    expect(text).toBe("inline");
  }),
);

const OTHER = new TextEncoder().encode("(() => {})();\n");

it.effect.each([
  {
    pack: "the pinned text",
    file: [TEXT, "2.3.0"],
    read: "(() => {postMessage(1)})();\n",
  },
  { pack: "no pack", file: null, read: { kind: "pack-absent" } },
  {
    pack: "an older entry",
    file: [OTHER, "2.2.0"],
    read: { kind: "pack-outdated" },
  },
  {
    pack: "a newer entry",
    file: [OTHER, "2.4.0"],
    read: { kind: "plugin-outdated" },
  },
  {
    pack: "other bytes at the version",
    file: [OTHER, "2.3.0"],
    read: { kind: "pack-damaged" },
  },
  { pack: "no entry", file: [], read: { kind: "pack-outdated" } },
] as const)(
  "reads the script that the build pins from the pack, and gives the status of the pack prompt otherwise: $pack",
  ({ file, read }) =>
    Effect.gen(function* () {
      const accepted = yield* Effect.promise(() => script("2.3.0"));
      const bytes = yield* Effect.promise(() =>
        file === null
          ? Promise.resolve(null)
          : file.length === 0
            ? writePack({ entries: [] })
            : packWith(new Uint8Array(file[0]), file[1]),
      );
      const result = yield* readScript(bytes, accepted);
      expect(result).toEqual(read);
    }),
);
