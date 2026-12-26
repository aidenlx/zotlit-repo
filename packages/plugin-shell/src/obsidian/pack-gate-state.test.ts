import { describe, expect, it, onTestFinished } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";

import { gateTexts } from "./__fixtures__/gate-texts.ts";
import type { PackGateState, PackProblem } from "./pack-gate-state.ts";
import { gatePrompt, gateState, versionProblem } from "./pack-gate-state.ts";

const PINNED = "2.3.0-beta.1";

describe("versionProblem", () => {
  it.each<[string | undefined, PackProblem | null]>([
    [undefined, { state: "absent" }],
    [PINNED, null],
    ["2.3.0-beta.0", { state: "mismatch", installed: "2.3.0-beta.0" }],
    ["2.3.0", { state: "mismatch", installed: "2.3.0" }],
  ])("answers for the pack version %s", (installed, problem) => {
    expect(versionProblem(installed, PINNED)).toEqual(problem);
  });
});

describe("gateState", () => {
  const absent: PackProblem = { state: "absent" };

  it("follows an install from the problem to its end", () => {
    expect(gateState(absent, "idle")).toBe(absent);
    expect(gateState(absent, "installing").state).toBe("installing");
    expect(gateState(absent, "failed").state).toBe("install-failed");
    expect(gateState(absent, "installed").state).toBe("installing");
  });

  it("is ready without a problem", () => {
    expect(gateState(null, "idle")).toEqual({ state: "ready" });
  });
});

describe("gatePrompt", () => {
  const names = {
    plugin: "ZotLit Reader",
    pack: "ZotLit Reader Pack",
    release: { version: PINNED, bytes: 6_400_000 },
  };

  it.each<[Exclude<PackGateState, { state: "ready" }>, string | null]>([
    [{ state: "absent" }, m.settings_resource_pack_install()],
    [
      { state: "mismatch", installed: "2.2.0" },
      m.settings_resource_pack_update(),
    ],
    [
      { state: "mismatch", installed: "2.4.0" },
      m.settings_resource_pack_install(),
    ],
    [{ state: "damaged" }, m.settings_resource_pack_reinstall()],
    [{ state: "installing" }, null],
    [{ state: "install-failed" }, m.settings_resource_pack_try_again()],
  ])("offers the button that fits %o", (now, label) => {
    expect(gatePrompt(now, names).installLabel).toBe(label);
  });

  it("speaks Chinese before the pack gives a language", () => {
    onTestFinished(() => runtime.reset());
    runtime.setTargetLocale("zh-CN");
    expect(gateTexts().filter((text) => !/\p{Script=Han}/u.test(text))).toEqual(
      [],
    );
  });
});
