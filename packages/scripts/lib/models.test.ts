import { describe, expect, it } from "vitest";

import {
  configRules,
  driftOf,
  judge,
  parseManifest,
  readVerdict,
  uncontrolledRules,
} from "./models.ts";

const manifest = `# Models

| Config | Model | View | Role | Expected | Reason |
|---|---|---|---|---|---|
| M-design | M |  | design | holds | the design |
| M-neg-a | M |  | neg control | breaks A | a fails |
| M-residual | M |  | accepted residual | breaks B | accepted |
| chart-m | M | view-m.mjs | chart | holds | the chart |
`;

const cfg = `CONSTANTS
  X = TRUE
SPECIFICATION Spec
INVARIANTS
  A
  B
PROPERTIES
  C
`;

const report = (broken: string[], hold: string[], unchecked: string[] = []) =>
  [
    "# M",
    ...broken.map(
      (rule) => `## ${rule} breaks\nThe shortest path has 2 steps.`,
    ),
    ...(unchecked.length > 0
      ? ["## Rules not checked", unchecked.join(", ")]
      : []),
    ...(hold.length > 0 ? ["## Rules that hold", hold.join(", ")] : []),
  ].join("\n");

describe("model manifest", () => {
  it("reads each row with its view, role and expected rules", () => {
    const rows = parseManifest(manifest);
    expect(rows.map((row) => row.config)).toEqual([
      "M-design",
      "M-neg-a",
      "M-residual",
      "chart-m",
    ]);
    expect(rows[1]).toMatchObject({ role: "neg control", expected: ["A"] });
    expect(rows[3]).toMatchObject({ view: "view-m.mjs", expected: "holds" });
  });

  it("reads the rules of a config", () => {
    expect(configRules(cfg)).toEqual(["A", "B", "C"]);
    expect(
      configRules("SPECIFICATION Spec\nINVARIANT A\nPROPERTY C\n"),
    ).toEqual(["A", "C"]);
  });

  it("names the rules that no neg control breaks", () => {
    const rows = parseManifest(manifest);
    const rules = new Map(rows.map((row) => [row.config, ["A", "B", "C"]]));
    expect(uncontrolledRules(rows, rules)).toEqual(
      new Map([["M", ["B", "C"]]]),
    );
  });
});

describe("verdicts", () => {
  const [design, neg] = parseManifest(manifest);

  it("accepts the exact set of broken rules", () => {
    expect(judge(neg!, readVerdict(report(["A"], ["B", "C"])))).toBeUndefined();
    expect(judge(neg!, readVerdict(report(["A", "B"], ["C"])))).toContain(
      "the run breaks A, B",
    );
    expect(
      judge(design!, readVerdict(report([], ["A", "B", "C"]))),
    ).toBeUndefined();
  });

  it("refuses a design run that left a rule unchecked", () => {
    expect(judge(design!, readVerdict(report([], ["A"], ["B"])))).toContain(
      "not checked: B",
    );
  });
});

describe("coverage drift", () => {
  const coverage = {
    baseline: "0123456789abcdef",
    files: [
      { path: "a.ts", machine: "A.row", blob: "1" },
      { path: "b.ts", blob: "2" },
    ],
  };

  it("is quiet while every covered file matches", () => {
    expect(
      driftOf(coverage, (path) =>
        path === "a.ts"
          ? { blob: "1", text: 'name: "A.row"' }
          : { blob: "2", text: "" },
      ),
    ).toEqual([]);
  });

  it("names a changed file, a gone file and a moved machine", () => {
    expect(
      driftOf(coverage, (path) =>
        path === "a.ts"
          ? { blob: "3", text: 'name: "B.row"' }
          : { blob: undefined, text: undefined },
      ),
    ).toEqual([
      'a.ts no longer defines the machine "A.row"',
      "a.ts changed since 012345678",
      "b.ts is gone since 012345678",
    ]);
  });
});
