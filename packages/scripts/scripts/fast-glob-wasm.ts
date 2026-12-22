#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  FAST_GLOB_CRATE as crate,
  FAST_GLOB_RECORD,
  FAST_GLOB_WASM as committed,
  fastGlobHashes,
} from "#fast-glob-wasm";

const { check } = await yargs(hideBin(process.argv))
  .usage("$0 [--check]\n\nBuild fast_glob.wasm from its crate.")
  .option("check", {
    type: "boolean",
    default: false,
    describe: "compare the build with the committed file, and write nothing",
  })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();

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
  if (!check) {
    copyFileSync(built, committed);
    writeFileSync(
      FAST_GLOB_RECORD,
      `${JSON.stringify(fastGlobHashes(), null, 2)}\n`,
    );
  } else if (!readFileSync(built).equals(readFileSync(committed))) {
    console.error(
      `${committed} differs from a build of its crate; run pnpm --filter @zotlit/scripts build:fast-glob-wasm.`,
    );
    process.exitCode = 1;
  }
} finally {
  rmSync(target, { recursive: true, force: true });
}
