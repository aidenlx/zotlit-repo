import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, onTestFailed } from "vitest";

import {
  FAST_GLOB_CRATE,
  FAST_GLOB_RECORD,
  fastGlobHashes,
} from "./fast-glob-wasm.ts";

const script = resolve(import.meta.dirname, "../scripts/fast-glob-wasm.ts");
const hasCargo =
  spawnSync("cargo", ["--version"], { cwd: FAST_GLOB_CRATE }).status === 0;

describe("fast_glob.wasm", () => {
  it("matches the hashes of its crate and of itself that the build recorded", () => {
    onTestFailed(() => {
      console.error(
        "The crate of fast-glob-wasm or fast_glob.wasm changed since the last build; run pnpm --filter @zotlit/scripts build:fast-glob-wasm.",
      );
    });
    expect(fastGlobHashes()).toEqual(
      JSON.parse(readFileSync(FAST_GLOB_RECORD, "utf8")),
    );
  });

  it.skipIf(!hasCargo)(
    "equals a build of its crate (skipped without cargo and the toolchain of fast-glob-wasm/rust-toolchain.toml)",
    () => {
      const build = spawnSync(process.execPath, [script, "--check"], {
        encoding: "utf8",
      });
      onTestFailed(() => {
        console.error(build.stderr);
      });
      expect(build.status).toBe(0);
    },
    300_000,
  );
});
