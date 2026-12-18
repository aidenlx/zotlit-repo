import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const FAST_GLOB_CRATE = resolve(
  import.meta.dirname,
  "../fast-glob-wasm",
);
export const FAST_GLOB_WASM = join(FAST_GLOB_CRATE, "fast_glob.wasm");
export const FAST_GLOB_RECORD = join(FAST_GLOB_CRATE, "fast_glob.json");
const INPUTS = [
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "src/lib.rs",
];

export interface FastGlobHashes {
  readonly inputs: string;
  readonly wasm: string;
}

export function fastGlobHashes(): FastGlobHashes {
  const inputs = createHash("sha256");
  for (const file of INPUTS)
    inputs
      .update(`${file}\0`)
      .update(readFileSync(join(FAST_GLOB_CRATE, file)))
      .update("\0");
  return {
    inputs: inputs.digest("hex"),
    wasm: createHash("sha256")
      .update(readFileSync(FAST_GLOB_WASM))
      .digest("hex"),
  };
}
