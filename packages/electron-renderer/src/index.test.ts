import assert from "node:assert/strict";
import { test } from "node:test";

import { electronEnvironment } from "./index.ts";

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
