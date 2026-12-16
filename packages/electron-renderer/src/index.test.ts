import assert from "node:assert/strict";
import { test } from "node:test";

import { electronEnvironment, runElectronProcess } from "./index.ts";

void test("starts the test Electron with ELECTRON_RUN_AS_NODE absent, as Windows reads an empty value as set", () => {
  for (const parent of [
    { PATH: "/bin", ELECTRON_RUN_AS_NODE: "1" },
    { PATH: "/bin" },
  ]) {
    const env = electronEnvironment(parent);
    assert.equal(Object.hasOwn(env, "ELECTRON_RUN_AS_NODE"), false);
    assert.equal(env.PATH, "/bin");
  }
});

void test("reports a timeout when the process exits 0 on SIGTERM", async () => {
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
