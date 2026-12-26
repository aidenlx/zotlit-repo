import { describe, expect, it, onTestFinished } from "vitest";

import { runtime } from "@zotlit/plugin-messages/runtime.ts";

import { gateTexts } from "./__fixtures__/gate-texts.ts";
import type {
  GateAction,
  PackGateState,
  PackProblem,
} from "./pack-gate-state.ts";
import {
  entriesProblem,
  gatePrompt,
  gateState,
  versionProblem,
} from "./pack-gate-state.ts";

const PINNED = "2.3.0-beta.1";

describe("versionProblem", () => {
  it.each<[string | undefined, PackProblem | null]>([
    [undefined, { state: "absent" }],
    [PINNED, null],
    [
      "2.3.0-beta.0",
      { state: "mismatch", installed: "2.3.0-beta.0", pinned: PINNED },
    ],
    ["2.3.0", { state: "mismatch", installed: "2.3.0", pinned: PINNED }],
  ])("answers for the pack version %s", (installed, problem) => {
    expect(versionProblem(installed, PINNED)).toEqual(problem);
  });
});

describe("entriesProblem", () => {
  const beside = { pinned: PINNED, held: false, besideZotlit: true };

  it("accepts any pack version that holds the pinned entries", () => {
    expect(
      entriesProblem({ ...beside, installed: "9.0.0", held: true }),
    ).toBeNull();
  });

  it("names the plugin to update beside ZotLit, and offers no other pack", () => {
    expect(entriesProblem({ ...beside, installed: "2.2.0" })).toEqual({
      state: "update-needed",
      of: "zotlit",
      installed: "2.2.0",
    });
    expect(entriesProblem({ ...beside, installed: "2.4.0" })).toEqual({
      state: "update-needed",
      of: "this-plugin",
      installed: "2.4.0",
    });
  });

  it("offers its own pinned pack without ZotLit", () => {
    expect(
      entriesProblem({ ...beside, installed: "2.4.0", besideZotlit: false }),
    ).toEqual({ state: "mismatch", installed: "2.4.0", pinned: PINNED });
  });

  it("calls the pinned pack without its entries damaged", () => {
    expect(entriesProblem({ ...beside, installed: PINNED })).toEqual({
      state: "damaged",
      installed: PINNED,
    });
  });
});

describe("gateState", () => {
  const absent: PackProblem = { state: "absent" };

  it("follows an install from the problem to its end", () => {
    expect(gateState(absent, "idle")).toBe(absent);
    expect(gateState(absent, "installing").state).toBe("installing");
    expect(gateState(absent, "failed")).toEqual({
      state: "install-failed",
      cause: absent,
    });
    // The reload follows, so the prompt does not come back between the two.
    expect(gateState(absent, "installed").state).toBe("installing");
  });

  it("is ready without a problem", () => {
    expect(gateState(null, "idle")).toEqual({ state: "ready" });
  });
});

describe("gatePrompt", () => {
  const plugin = { id: "zotlit-reader", name: "ZotLit Reader" };
  const release = { bytes: 6_400_000, version: PINNED };
  const targetOf = (action: GateAction | null) =>
    action?.kind === "open-page" ? action.id : (action?.version ?? null);

  it.each<[Exclude<PackGateState, { state: "ready" }>, string | null]>([
    [{ state: "absent" }, PINNED],
    [{ state: "mismatch", installed: "2.2.0", pinned: PINNED }, PINNED],
    [{ state: "mismatch", installed: "2.4.0", pinned: PINNED }, PINNED],
    [{ state: "damaged", installed: "2.4.0" }, "2.4.0"],
    [{ state: "install-failed", cause: { state: "absent" } }, PINNED],
    [
      {
        state: "install-failed",
        cause: { state: "damaged", installed: "2.4.0" },
      },
      "2.4.0",
    ],
    [{ state: "installing" }, null],
    [{ state: "update-needed", of: "zotlit", installed: "2.2.0" }, "zotlit"],
    [
      { state: "update-needed", of: "this-plugin", installed: "2.4.0" },
      "zotlit-reader",
    ],
  ])("installs a version or opens a plugin page for %o", (now, target) => {
    expect(targetOf(gatePrompt(now, plugin, release).action)).toBe(target);
  });

  it("speaks Chinese before the pack gives a language", () => {
    onTestFinished(() => runtime.reset());
    runtime.setTargetLocale("zh-CN");
    expect(gateTexts().filter((text) => !/\p{Script=Han}/u.test(text))).toEqual(
      [],
    );
  });

  it("says which side is older", () => {
    const textOf = (installed: string) =>
      gatePrompt(
        { state: "mismatch", installed, pinned: PINNED },
        plugin,
        release,
      ).text;
    expect(textOf("2.2.0")).toContain("ZotLit Reader was updated");
    expect(textOf("2.4.0")).toContain("Update ZotLit Reader");
  });
});
