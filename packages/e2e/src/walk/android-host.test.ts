import { describe, expect, it } from "vitest";

import { androidRequestEnded } from "./android-host.ts";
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
