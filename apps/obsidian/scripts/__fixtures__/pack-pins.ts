import { packDevice } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__/managed-binary.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import resources from "../../../resources/package.json" with { type: "json" };
import { acceptedBinaries } from "../accepted-binaries.ts";

export const PACK_PINS = acceptedBinaries();

export const SQLITE_ENGINE_PIN = resources.version;

export async function engineDevice(bytes: Uint8Array<ArrayBuffer>) {
  const file = await writePack({
    entries: [
      {
        name: "sqlite-engine",
        bytes,
        sha256: await sha256Hex(bytes),
        upstreamVersion: SQLITE_ENGINE_PIN,
      },
    ],
  });
  return packDevice(file, "1.0.0", PACK_PINS);
}
