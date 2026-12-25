import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PackEntryPin, PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";

/** The folder of apps/obsidian where a build writes the worker scripts that the Resource Pack holds, `<name>.js` and its pin `<name>.json`: in dist, which the development build does not empty. */
export const zotlitPackEntriesDir = (
  mode: "production" | "development",
): string =>
  mode === "production" ? "dist/pack-entries" : "dist/pack-entries-dev";

/** With `1`, a development build of ZotLit and of the Resource Pack puts the worker scripts in the pack as a production build does: build ZotLit first. */
export const ZOTLIT_PACK_SCRIPTS_ENV = "ZOTLIT_PACK_SCRIPTS";

export interface ZotLitPackEntry extends PackEntryPin {
  readonly name: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** The worker scripts of the ZotLit build in `appDir`, as the ZotLit build accepts them. */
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
