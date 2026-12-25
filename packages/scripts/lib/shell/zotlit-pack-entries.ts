import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PackEntryPin, PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";

/** The folder of apps/obsidian where its production build writes the worker scripts that the Resource Pack holds: `<name>.js` and its pin `<name>.json`. */
export const ZOTLIT_PACK_ENTRIES_DIR = "dist/pack-entries";

export interface ZotLitPackEntry extends PackEntryPin {
  readonly name: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** The worker scripts of the ZotLit build in `appDir`, as the ZotLit build accepts them. */
export async function readZotLitPackEntries(
  appDir: string,
): Promise<readonly ZotLitPackEntry[]> {
  const dir = join(appDir, ZOTLIT_PACK_ENTRIES_DIR);
  const names = (await readdir(dir))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .toSorted();
  if (names.length === 0)
    throw new Error(`${dir} holds no worker script; build @zotlit/obsidian`);
  return Promise.all(
    names.map(async (name) => {
      const pin: unknown = JSON.parse(
        await readFile(join(dir, `${name}.json`), "utf8"),
      );
      const pins = parsePackPins({ packEntries: { [name]: pin } });
      return {
        name,
        ...pins[name]!,
        bytes: new Uint8Array(await readFile(join(dir, `${name}.js`))),
      };
    }),
  );
}

export const pinsOf = (entries: readonly ZotLitPackEntry[]): PackPins =>
  Object.fromEntries(
    entries.map(({ name, version, sha256 }) => [name, { version, sha256 }]),
  );
