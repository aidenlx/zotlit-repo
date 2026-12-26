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
    [undefined, { state: "absent", pinned: PINNED }],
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
  const alone = { pinned: PINNED, held: false, zotlit: undefined };

  it("accepts any pack version that holds the pinned entries", () => {
    expect(
      entriesProblem({
        ...alone,
        installed: "9.0.0",
        held: true,
        zotlit: "9.1.0",
      }),
    ).toBeNull();
  });

  it.each<[string, string | undefined, string]>([
    ["its own pin without ZotLit", undefined, PINNED],
    ["its own pin beside a ZotLit from before the pack", "2.2.0", PINNED],
    ["the version of a newer ZotLit", "2.4.0", "2.4.0"],
  ])("asks for %s when there is no pack", (_, zotlit, pinned) => {
    expect(entriesProblem({ ...alone, installed: undefined, zotlit })).toEqual({
      state: "absent",
      pinned,
    });
  });

  it("asks for the pack of ZotLit when ZotLit was updated before the pack", () => {
    expect(
      entriesProblem({ ...alone, installed: "2.2.0", zotlit: "2.4.0" }),
    ).toEqual({ state: "mismatch", installed: "2.2.0", pinned: "2.4.0" });
  });

  it("names the plugin to update beside the pack of ZotLit, and offers no other pack", () => {
    expect(
      entriesProblem({ ...alone, installed: "2.2.0", zotlit: "2.2.0" }),
    ).toEqual({ state: "update-needed", of: "zotlit", installed: "2.2.0" });
    expect(
      entriesProblem({ ...alone, installed: "2.4.0", zotlit: "2.4.0" }),
    ).toEqual({
      state: "update-needed",
      of: "this-plugin",
      installed: "2.4.0",
    });
  });

  it("offers its own pinned pack without ZotLit", () => {
    expect(entriesProblem({ ...alone, installed: "2.4.0" })).toEqual({
      state: "mismatch",
      installed: "2.4.0",
      pinned: PINNED,
    });
  });

  it("calls the pinned pack without its entries damaged", () => {
    expect(entriesProblem({ ...alone, installed: PINNED })).toEqual({
      state: "damaged",
      installed: PINNED,
    });
  });
});

describe("gateState", () => {
  const absent: PackProblem = { state: "absent", pinned: PINNED };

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
  const release = { bytes: 6_400_000 };
  const targetOf = (action: GateAction | null) =>
    action?.kind === "open-page" ? action.id : (action?.version ?? null);

  it.each<[Exclude<PackGateState, { state: "ready" }>, string | null]>([
    [{ state: "absent", pinned: PINNED }, PINNED],
    [{ state: "mismatch", installed: "2.2.0", pinned: PINNED }, PINNED],
    [{ state: "mismatch", installed: "2.4.0", pinned: PINNED }, PINNED],
    [{ state: "damaged", installed: "2.4.0" }, "2.4.0"],
    [
      { state: "install-failed", cause: { state: "absent", pinned: PINNED } },
      PINNED,
    ],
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
