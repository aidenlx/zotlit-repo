import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PackEntryPin, PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";

/** Where a build of apps/obsidian writes `<name>.js` and its pin `<name>.json` for each Pack Entry. The development entries are also under dist/, because the development build empties its output folder, dist-dev/. */
export const zotlitPackEntriesDir = (
  mode: "production" | "development",
): string =>
  mode === "production" ? "dist/pack-entries" : "dist/pack-entries-dev";

/** With `1`, a development build of ZotLit and of the Resource Pack puts the worker scripts and the Lua filter in the pack, as a production build does. Build ZotLit first. */
export const ZOTLIT_PACK_SCRIPTS_ENV = "ZOTLIT_PACK_SCRIPTS";

export interface ZotLitPackEntry extends PackEntryPin {
  readonly name: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** The worker scripts and the Lua filter that the ZotLit build in `appDir` wrote, each with its pin. */
export async function readZotLitPackEntries(
  appDir: string,
  mode: "production" | "development" = "production",
): Promise<readonly ZotLitPackEntry[]> {
  const dir = join(appDir, zotlitPackEntriesDir(mode));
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
