import type { OutlineModelFiles } from "#model.ts";
import { readFile } from "node:fs/promises";

const modelFile = async (name: string): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(
    await readFile(new URL(`../../model/${name}`, import.meta.url)),
  );

export const MODEL_FILES: OutlineModelFiles = {
  wasm: await modelFile("pageline.wasm"),
  net: await modelFile("net.bin"),
  tree: await modelFile("tree.bin"),
};
