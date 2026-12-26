import { readdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";

import type { PackEntryPin, PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";

import type { ScriptPack } from "./embedded-worker.ts";

/** Where a build of ZotLit and of ZotLit Reader writes `<name>.js` and its pin `<name>.json` for each Pack Entry. The development entries are also under dist/, because the development build empties its output folder, dist-dev/. */
export const zotlitPackEntriesDir = (
  mode: "production" | "development",
): string =>
  mode === "production" ? "dist/pack-entries" : "dist/pack-entries-dev";

/** With `1`, a development build of ZotLit, ZotLit Reader and the pack of each puts the worker scripts, the Lua filter and the Language Packs in the pack, as a production build does. Build ZotLit and ZotLit Reader first. */
export const ZOTLIT_PACK_SCRIPTS_ENV = "ZOTLIT_PACK_SCRIPTS";

/** The emptied folder of the Pack Entries of a build of `appDir`, or undefined for a development build that holds them in its main.js. */
export async function emptyScriptPack(
  appDir: string,
  { mode, version }: { readonly mode: string; readonly version: string },
): Promise<ScriptPack | undefined> {
  const isProd = mode === "production";
  if (!isProd && process.env[ZOTLIT_PACK_SCRIPTS_ENV] !== "1") return undefined;
  const dir = join(
    appDir,
    zotlitPackEntriesDir(isProd ? "production" : "development"),
  );
  await rm(dir, { recursive: true, force: true });
  return { dir, version };
}

export interface ZotLitPackEntry extends PackEntryPin {
  readonly name: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** The worker scripts, the Lua filter and the Language Packs that the build in `appDir` wrote, each with its pin. */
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
    throw new Error(
      `${dir} holds no Pack Entry; build ${basename(appDir)} first`,
    );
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

/** The entries of `appDir` for the pack of that plugin: none for a development pack, unless ZOTLIT_PACK_SCRIPTS=1. */
export async function zotlitPackSources(
  appDir: string,
  mode: "production" | "development",
): Promise<readonly PackSource[]> {
  if (mode === "development" && process.env[ZOTLIT_PACK_SCRIPTS_ENV] !== "1")
    return [];
  return (await readZotLitPackEntries(appDir, mode)).map(
    ({ name, bytes, sha256, version }) => ({
      name,
      bytes,
      sha256,
      upstreamVersion: version,
    }),
  );
}

export const pinsOf = (entries: readonly ZotLitPackEntry[]): PackPins =>
  Object.fromEntries(
    entries.map(({ name, version, sha256 }) => [name, { version, sha256 }]),
  );
