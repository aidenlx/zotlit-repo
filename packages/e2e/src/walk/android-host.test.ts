import { describe, expect, it } from "vitest";

import { androidRequestEnded, groupIsOurs } from "./android-host.ts";
import { EXIT_SESSION_GONE } from "./socket.ts";

describe("the Android request result", () => {
  it("uses only the exit code, not a Connect or ENOENT error in the text", () => {
    expect(
      androidRequestEnded({
        status: 1,
        stderr:
          'Missing: {"role":"button","name":"Connect to Zotero"} (no element matches)',
      }),
    ).toBe(false);
    expect(
      androidRequestEnded({
        status: 1,
        stderr: "Error: ENOENT: no such file or directory",
      }),
    ).toBe(false);
    expect(androidRequestEnded({ status: EXIT_SESSION_GONE, stderr: "" })).toBe(
      true,
    );
    expect(androidRequestEnded({ status: null, stderr: "" })).toBe(false);
  });
});

describe("the process groups that stop ends", () => {
  const row = (command: string, start = "Thu Dec 17 00:24:49 2026") => ({
    pid: 500,
    ppid: 1,
    pgid: 500,
    start,
    command,
  });
  const walk = "node vitest run src/mobile/walk.mobile.e2e.ts";
  const group = { id: 500, leaderStart: "Thu Dec 17 00:24:49 2026" };

  it("takes the recorded group, also after its leader ended", () => {
    expect(groupIsOurs([row(walk)], group)).toBe(true);
    expect(groupIsOurs([{ ...row(walk), pid: 501 }], group)).toBe(true);
  });

  it("leaves a later group with the same number, and a group of another command", () => {
    expect(groupIsOurs([row(walk, "Thu Dec 17 09:00:00 2026")], group)).toBe(
      false,
    );
    expect(groupIsOurs([row("adb server")], group)).toBe(false);
    expect(groupIsOurs([], group)).toBe(false);
  });
});
