#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const crate = resolve(import.meta.dirname, "../fast-glob-wasm");
const committed = join(crate, "fast_glob.wasm");
const { check } = parseArgs({
  options: { check: { type: "boolean", default: false } },
}).values;

const target = mkdtempSync(join(tmpdir(), "fast-glob-wasm-"));
try {
  const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
  execFileSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--target",
      "wasm32-unknown-unknown",
      "--target-dir",
      target,
    ],
    {
      cwd: crate,
      stdio: ["ignore", "ignore", "inherit"],
      env: {
        ...process.env,
        RUSTFLAGS: `--remap-path-prefix=${cargoHome}=/cargo --remap-path-prefix=${crate}=/crate`,
      },
    },
  );
  const built = join(
    target,
    "wasm32-unknown-unknown/release/fast_glob_wasm.wasm",
  );
  if (!check) copyFileSync(built, committed);
  else if (!readFileSync(built).equals(readFileSync(committed))) {
    console.error(
      `${committed} differs from a build of its crate; run pnpm --filter @zotlit/scripts build:fast-glob-wasm.`,
    );
    process.exitCode = 1;
  }
} finally {
  rmSync(target, { recursive: true, force: true });
}
