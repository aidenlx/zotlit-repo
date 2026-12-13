import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";

import { killGroup } from "#process-group";

const stateOf = (pid: number) =>
  spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
    encoding: "utf8",
  }).stdout.trim();

describe.skipIf(process.platform === "win32")("killGroup", () => {
  it("takes a group whose processes have exited as gone", async () => {
    const child = spawn("true", { detached: true, stdio: "ignore" });
    const closed = once(child, "close");
    // The event loop reaps a child, so this wait for its exit does not yield.
    for (let tries = 0; tries < 500; tries++)
      if (stateOf(child.pid!).startsWith("Z")) break;
    expect(stateOf(child.pid!)).toMatch(/^Z/);

    expect(() => killGroup(child.pid!)).not.toThrow();
    await closed;
    expect(() => killGroup(child.pid!)).not.toThrow();
  });
});
