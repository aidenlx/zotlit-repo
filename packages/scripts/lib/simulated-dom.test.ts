import { globSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { SimulatedDomCounts } from "./simulated-dom.ts";
import {
  countTestUse,
  lowerSimulatedDomBaseline,
  readSimulatedDomBaseline,
  simulatedDomCounts,
  simulatedDomErrors,
  testEnvironment,
  writeSimulatedDomBaseline,
} from "./simulated-dom.ts";

const FILE = "packages/notes/src/view.test.ts";
const counts = (parts: Partial<SimulatedDomCounts>): SimulatedDomCounts => ({
  cases: {},
  polls: {},
  ...parts,
});

describe("testEnvironment", () => {
  const dom = [{ environment: "happy-dom", files: [FILE] }];

  it("takes the environment of the project, and node when it names none", () => {
    expect(testEnvironment("", dom)).toBe("happy-dom");
    expect(testEnvironment("", [{ files: [FILE] }])).toBe("node");
  });

  it.each([
    ["// @vitest-environment node", "node"],
    ["/**\n * Menus\n * @jest-environment jsdom\n */", "jsdom"],
  ])("prefers the directive of %j", (source, environment) => {
    expect(testEnvironment(source, dom)).toBe(environment);
  });
});

describe("countTestUse", () => {
  it.each([
    ["it('a', () => {}); test('b', () => {})", 2],
    [
      'import { it as effectIt } from "@effect/vitest";\neffectIt.effect("a", run)',
      1,
    ],
    ["it.each([1, 2, 3] as const)('a', run)", 3],
    ["const ROWS: Row[] = [1, 2];\nit.effect.each(ROWS)('a', run)", 2],
    ["it.each(rows())('a', run)", 1],
    ["for (const on of [false, true]) it('a', run);\nit('b', run)", 3],
    ["describe.each([1, 2])('s', () => { it('a', run); });\nit('b', run)", 3],
    [
      "describe.each([1, 2])('s', () => { for (const x of [1, 2, 3]) it.each([1, 2])('a', run); })",
      12,
    ],
    ["it.skipIf(!mac)('a', run)", 1],
    ["const macIt = it.runIf(mac)", 0],
    ["it.layer(Db)('suite', (it) => { it.effect('a', run); })", 1],
    ["items.find((it) => it.classes.includes('a'))", 0],
  ])("counts the cases of %j", (source, cases) => {
    expect(countTestUse(FILE, source)).toEqual({ cases, polls: 0 });
  });

  it("counts the calls that poll", () => {
    const source =
      "await vi.waitFor(read); await vi.waitUntil(read); await expect.poll(read).toBe(1); events.poll();";
    expect(countTestUse(FILE, source)).toEqual({ cases: 0, polls: 3 });
  });
});

it("counts the cases outside the packages of the primitives, and the polling waits everywhere", () => {
  const use = { cases: 2, polls: 1 };
  expect(
    simulatedDomCounts(
      new Map([
        [FILE, use],
        ["packages/ui/src/button.test.tsx", use],
        ["packages/obsidian-kit/src/menu.test.ts", { cases: 4, polls: 0 }],
      ]),
    ),
  ).toEqual({
    cases: { [FILE]: 2 },
    polls: { [FILE]: 1, "packages/ui/src/button.test.tsx": 1 },
  });
});

describe("simulatedDomErrors", () => {
  const baseline = counts({ cases: { [FILE]: 2 }, polls: { [FILE]: 1 } });

  it.each([
    ["a new file", counts({ cases: { ...baseline.cases, "a.test.ts": 1 } })],
    ["a new case", counts({ cases: { [FILE]: 3 } })],
  ])("refuses %s, with the policy", (_, now) => {
    expect(simulatedDomErrors(now, { ...baseline, polls: {} })).toEqual([
      expect.stringContaining("policies/ui-testing.md"),
    ]);
  });

  it("refuses a new polling wait", () => {
    expect(
      simulatedDomErrors({ ...baseline, polls: { [FILE]: 2 } }, baseline),
    ).toEqual([expect.stringContaining("policies/test-timing.md")]);
  });

  it.each([
    ["fewer cases", counts({ ...baseline, cases: { [FILE]: 1 } })],
    ["no file", counts({ ...baseline, cases: {} })],
  ])("asks for a lower baseline when there are %s", (_, now) => {
    expect(simulatedDomErrors(now, baseline)).toEqual([
      expect.stringContaining("--lower-baseline"),
    ]);
  });
});

it("lowers the baseline and raises nothing", () => {
  expect(
    lowerSimulatedDomBaseline(
      counts({ cases: { "a.test.ts": 1, "b.test.ts": 9, "new.test.ts": 1 } }),
      counts({
        cases: { "a.test.ts": 3, "b.test.ts": 2, "gone.test.ts": 4 },
        polls: { "a.test.ts": 1 },
      }),
    ),
  ).toEqual({ cases: { "a.test.ts": 1, "b.test.ts": 2 }, polls: {} });
});

it("keeps one baseline file for each workspace, and none when every number is gone", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "simulated-dom-"));
  const folder = join(temp.path, "baseline");
  const files = () => globSync("**/*.json", { cwd: folder }).sort();
  const baseline = counts({
    cases: { "apps/reader/src/a.test.ts": 3, [FILE]: 2 },
    polls: { [FILE]: 1 },
  });

  writeSimulatedDomBaseline(folder, baseline);
  expect(files()).toEqual(["apps/reader.json", "packages/notes.json"]);
  expect(readSimulatedDomBaseline(folder)).toEqual(baseline);

  writeSimulatedDomBaseline(folder, counts({}));
  expect(files()).toEqual([]);
  expect(readSimulatedDomBaseline(folder)).toEqual(counts({}));
});
