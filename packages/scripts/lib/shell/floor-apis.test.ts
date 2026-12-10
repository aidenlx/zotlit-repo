import { describe, expect, it } from "vitest";

import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";

import type { AllowedUse } from "./floor-apis.ts";
import {
  aboveFloorApis,
  floorApis,
  missingAtFloor,
  NO_FILLS,
} from "./floor-apis.ts";

const missing = missingAtFloor({ ios: "18.6", androidWebView: "133" });

const check = (
  code: string,
  floor: Floor = NO_FILLS,
  allow: readonly AllowedUse[] = [],
) => aboveFloorApis("bundle.js", code, { missing, floor, allow }).failures;

describe("missingAtFloor", () => {
  it("names the platforms that lack each API", () => {
    expect(missing.get("Math.sumPrecise")).toEqual([
      "iOS 18.6",
      "Android System WebView 133",
    ]);
    expect(missing.get("Symbol.dispose")).toEqual(["iOS 18.6"]);
    expect(missing.get("Uint8Array.prototype.toHex")).toEqual([
      "Android System WebView 133",
    ]);
    expect(missing.get("Map.prototype.getOrInsertComputed")).toHaveLength(2);
  });

  it("keeps out an API that the floor has and core-js only repairs", () => {
    expect(missing.has("Iterator.prototype.map")).toBe(false);
    expect(missing.has("Set.prototype.union")).toBe(false);
  });

  it("refuses a floor that the API lists were not measured on", () => {
    expect(() =>
      missingAtFloor({ ios: "26.0", androidWebView: "133" }),
    ).toThrow(/measure them on iOS 26\.0/);
  });
});

describe("aboveFloorApis", () => {
  it("reports globals, statics and methods that the floor lacks", () => {
    expect(
      check(
        [
          "Temporal.Now.instant();",
          "Math.sumPrecise([1, 2]);",
          "cache.getOrInsertComputed(key, make);",
          "globalThis.URLPattern;",
          "win.requestIdleCallback(pass);",
        ].join("\n"),
      ),
    ).toEqual([
      expect.stringMatching(
        /^Temporal \(missing on iOS 18\.6, Android System WebView 133\) in the chunk at offset 0: Temporal\.Now/,
      ),
      expect.stringMatching(
        /^Math\.sumPrecise \(missing on .+\) in the chunk at offset 24:/,
      ),
      expect.stringMatching(
        /^Map\.prototype\.getOrInsertComputed or WeakMap\.prototype\.getOrInsertComputed /,
      ),
      expect.stringMatching(/^URLPattern \(missing on iOS 18\.6\) /),
      expect.stringMatching(
        /^Window\.prototype\.requestIdleCallback \(missing on iOS 18\.6\) /,
      ),
    ]);
  });

  it("accepts feature tests, local names, property keys and writes", () => {
    expect(
      check(
        [
          'if (typeof requestIdleCallback === "function") {}',
          "const navigation = load(); navigation.go();",
          "const options = { Temporal: 1, scheduler: 2 };",
          "options.Temporal;",
          "table.getOrInsert = 1;",
          "items.map(f); iterator.take(1); values.includes(x);",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("accepts an API that the chunk's floor fills", () => {
    expect(
      check("Math.sumPrecise(values);", {
        "core-js/modules/es.math.sum-precise": ["Math.sumPrecise"],
      }),
    ).toEqual([]);
  });

  it("accepts an allowed use only in the module that the allowlist names", () => {
    const code = [
      "// ../../node_modules/effect/dist/Scheduler.js",
      "const scheduler = globalThis.scheduler;",
      "// ../../packages/app/src/idle.ts",
      "globalThis.scheduler.postTask(f);",
    ].join("\n");
    expect(
      check(code, NO_FILLS, [
        {
          api: "scheduler",
          module: "effect/dist/Scheduler.js",
          reason: "tests postTask",
        },
      ]),
    ).toEqual([
      expect.stringMatching(
        /^scheduler \(.+\) in packages\/app\/src\/idle\.ts /,
      ),
    ]);
  });
});

describe("floorApis", () => {
  const SCHEDULER: AllowedUse = {
    api: "scheduler",
    module: "effect/dist/Scheduler.js",
    reason: "tests postTask",
  };
  const build = (code: string, allow: readonly AllowedUse[]) => {
    const plugin = floorApis({ missing, floor: NO_FILLS, allow });
    const context = {
      error: (message: string) => {
        throw new Error(message);
      },
    };
    const hook = (name: "buildStart" | "renderChunk" | "generateBundle") =>
      plugin[name] as (...args: unknown[]) => unknown;
    hook("buildStart").call(context);
    hook("renderChunk").call(context, code, { fileName: "main.js" });
    hook("generateBundle").call(context);
  };
  const code = [
    "// ../../node_modules/effect/dist/Scheduler.js",
    "const scheduler = globalThis.scheduler;",
  ].join("\n");

  it("passes when each allowlist entry matches a use", () => {
    expect(() => build(code, [SCHEDULER])).not.toThrow();
  });

  it("fails on an allowlist entry that matches no use", () => {
    const stale: AllowedUse = {
      api: "Temporal",
      module: "packages/app/src/clock.ts",
      reason: "gone",
    };
    expect(() => build(code, [SCHEDULER, stale])).toThrow(
      /match no use in the bundle:\nTemporal in packages\/app\/src\/clock\.ts\n/,
    );
  });
});
