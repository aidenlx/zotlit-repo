import type { OutlineModelFiles } from "#model.ts";
import { readFile } from "node:fs/promises";

const fileOf = async (module: string): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await readFile(new URL(import.meta.resolve(module))));

export const MODEL_FILES: OutlineModelFiles = {
  wasm: await fileOf("@zotlit/pdf-outline/model/pageline.wasm"),
  net: await fileOf("@zotlit/pdf-outline-model/net.bin"),
  tree: await fileOf("@zotlit/pdf-outline-model/tree.bin"),
};
