import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  electronBinary,
  electronEnvironment,
  runElectronProcess,
} from "./index.ts";

test("starts the test Electron with ELECTRON_RUN_AS_NODE absent, as Windows reads an empty value as set", () => {
  for (const parent of [
    { PATH: "/bin", ELECTRON_RUN_AS_NODE: "1" },
    { PATH: "/bin" },
  ]) {
    const env = electronEnvironment(parent);
    assert.equal(Object.hasOwn(env, "ELECTRON_RUN_AS_NODE"), false);
    assert.equal(env.PATH, "/bin");
  }
});

test("fails with the install command until the checkout has an Electron binary", async () => {
  await using electron = await mkdtempDisposable(join(tmpdir(), "electron-"));
  const installCommand =
    /node packages\/electron-renderer\/node_modules\/electron\/install\.js/;
  assert.throws(() => electronBinary({}, electron.path), installCommand);

  await writeFile(join(electron.path, "path.txt"), "electron");
  assert.throws(() => electronBinary({}, electron.path), installCommand);

  await mkdir(join(electron.path, "dist"));
  await writeFile(join(electron.path, "dist", "electron"), "");
  assert.equal(
    electronBinary({}, electron.path),
    join(electron.path, "dist", "electron"),
  );
});

test("reports a timeout when the process exits 0 on SIGTERM", async () => {
  const script =
    'process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000);';
  await assert.rejects(
    runElectronProcess({
      command: process.execPath,
      args: ["-e", script],
      timeoutMs: 1_500,
    }),
    /did not finish within 1500 ms/,
  );
});
