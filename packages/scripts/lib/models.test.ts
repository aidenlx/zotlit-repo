import { describe, expect, it } from "vitest";

import {
  configRules,
  judge,
  parseManifest,
  readVerdict,
  selectionProblems,
  uncontrolledRules,
} from "./models.ts";

const manifest = `# Models

| Config | Model | View | Role | Expected | Reason |
|---|---|---|---|---|---|
| M-design | M |  | design | holds | the design |
| M-neg-a | M |  | neg control | breaks A | a fails |
| M-residual | M |  | accepted residual | breaks B | accepted |
| M-observed | M |  | observation | breaks C | a noted case |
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
      "M-observed",
      "chart-m",
    ]);
    expect(rows[1]).toMatchObject({ role: "neg control", expected: ["A"] });
    expect(rows[4]).toMatchObject({ view: "view-m.mjs", expected: "holds" });
  });

  it("reads the rules of a config", () => {
    expect(configRules(cfg)).toEqual(["A", "B", "C"]);
    expect(
      configRules("SPECIFICATION Spec\nINVARIANT A\nPROPERTY C\n"),
    ).toEqual(["A", "C"]);
  });

  it("names the rules that no neg control or observation breaks", () => {
    const rows = parseManifest(manifest);
    const rules = new Map(rows.map((row) => [row.config, ["A", "B", "C"]]));
    expect(uncontrolledRules(rows, rules)).toEqual(new Map([["M", ["B"]]]));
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

describe("the models to run", () => {
  const manifests = [
    { path: "a/models/MANIFEST.md", rows: parseManifest(manifest) },
  ];

  it("accepts no name and the name of a model", () => {
    expect(selectionProblems([], manifests)).toEqual([]);
    expect(selectionProblems(["M"], manifests)).toEqual([]);
  });

  it("refuses a config name or a misspelled model and lists the models", () => {
    expect(selectionProblems(["M-design", "Mx"], manifests)).toEqual([
      "M-design is not a model. The models are: M",
      "Mx is not a model. The models are: M",
    ]);
  });

  it("refuses a manifest with no config rows", () => {
    expect(
      selectionProblems(
        [],
        [{ path: "b/models/MANIFEST.md", rows: parseManifest("# Models\n") }],
      ),
    ).toEqual(["b/models/MANIFEST.md has no config rows"]);
  });

  it("refuses a repository with no manifest", () => {
    expect(selectionProblems([], [])).toEqual([
      "no models/MANIFEST.md was found",
    ]);
  });
});
