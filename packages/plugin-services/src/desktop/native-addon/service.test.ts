import type { PackLibraryDevice } from "#desktop/managed-binary/pack-library.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, assert, describe, expect } from "vitest";

import { cloneFile } from "@zotlit/obsidian-desktop/clone-file.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { hostAddon } from "@zotlit/search-tokenizer/libraries.ts";

import { makeNativeAddon } from "./service.ts";

import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "#obsidian/managed-binary/__fixtures__/managed-binary.ts";

const ADDON = hostAddon();

const root = mkdtempSync(join(tmpdir(), "zotlit-native-addon-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const DEVICE: PackLibraryDevice = {
  binDirectory: Effect.succeed(join(root, "zotlit", "bin")),
  platform: process.platform,
  arch: process.arch,
};

const nativeAddon = Effect.fnUntraced(function* (
  bytes: Uint8Array<ArrayBuffer>,
  device: PackLibraryDevice = DEVICE,
) {
  const entries = { [`native-${process.platform}-${process.arch}`]: bytes };
  const ports = yield* Effect.promise(async () =>
    packDevice(await packFile(entries), "1.2.0", await acceptedPins(entries)),
  );
  return yield* makeNativeAddon(device).pipe(
    Effect.provide(
      Layer.merge(layerPackDevice({ required: ports }), NodeFileSystem.layer),
    ),
  );
});

describe("the Native Addon on desktop", () => {
  it.effect("names the platform that the pack has no addon for", () =>
    Effect.gen(function* () {
      const addon = yield* nativeAddon(new Uint8Array(1), {
        ...DEVICE,
        platform: "win32",
        arch: "ia32",
      });
      const status = yield* addon.status;
      expect(status).toEqual({
        kind: "unsupported-platform",
        platform: "Windows ia32",
      });
    }),
  );

  it.effect("gives the system's own error for a file that does not load", () =>
    Effect.gen(function* () {
      const bytes = new Uint8Array(new TextEncoder().encode("not an addon"));
      const addon = yield* nativeAddon(bytes);
      const status = yield* addon.status;
      assert(status.kind === "failed", JSON.stringify(status));
      expect(status.detail).toContain(
        `${yield* Effect.promise(() => sha256Hex(bytes))}.node`,
      );
    }),
  );

  it.effect.skipIf(ADDON === null)(
    "clones a file, and does not write over a file that exists",
    () =>
      Effect.gen(function* () {
        const addon = yield* nativeAddon(new Uint8Array(readFileSync(ADDON!)));
        expect((yield* addon.status).kind).toBe("ready");
        const source = join(root, "source.bin");
        const target = join(root, "target.bin");
        writeFileSync(source, "clone me");

        const method = yield* addon.cloneMethod;
        yield* cloneFile(source, target, method);
        expect(readFileSync(target, "utf8")).toBe("clone me");
        const again = yield* Effect.flip(cloneFile(source, target, method));
        expect(again).toMatchObject({
          _tag: "PlatformError",
          reason: { _tag: "AlreadyExists" },
        });
      }),
  );
});
