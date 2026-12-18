import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it, onTestFailed } from "vitest";

const script = resolve(import.meta.dirname, "../scripts/fast-glob-wasm.ts");
const toolchain = spawnSync("cargo", ["--version"], {
  cwd: resolve(import.meta.dirname, "../fast-glob-wasm"),
  encoding: "utf8",
});
const hasCargo = toolchain.status === 0;

describe("fast_glob.wasm", () => {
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
