import { describe, expect, it } from "vitest";

import { reachable } from "./e2e-run-fixture.ts";
import { registerEndToEndRunHooks, run } from "./e2e-run-lifecycle.ts";
import { WALK_ENV } from "./walk/walk-mode.ts";

describe.skipIf(!reachable || !process.env[WALK_ENV])("Walk", () => {
  registerEndToEndRunHooks();

  it("starts the Fixture vault for a walk", () => {
    expect(run.vaultId).not.toBe("");
  });
});
