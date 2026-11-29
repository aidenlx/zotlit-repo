import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  matchesCollection,
  matchesNodeTest,
  projectCollection,
} from "./test-gates.ts";
import {
  baselineDriftErrors,
  baselineGrowthErrors,
  countFindings,
  domTestErrors,
  parseBaseline,
} from "./test-policy.ts";

const cwd = resolve("fixture/package");
const defaults = {
  include: ["**/*.{test,spec}.?(c|m)[jt]s?(x)"],
  exclude: ["**/node_modules/**"],
};
describe("gate collection matcher", () => {
  it.each([
    ["src/value.test.ts", true],
    ["src/view.test.tsx", true],
    ["src/value.test.mts", true],
    ["src/.hidden.test.ts", true],
    ["src/value.ts", false],
    ["node_modules/dependency/value.test.ts", false],
    ["../sibling/value.test.ts", false],
  ])("matches the default collection for %s", (path, expected) => {
    expect(
      matchesCollection(
        resolve(cwd, path),
        projectCollection({}, cwd, defaults),
      ),
    ).toBe(expected);
  });

  it.each([
    ["src/kept.test.ts", true],
    ["src/excluded.test.ts", false],
    ["scripts/kept.test.ts", false],
  ])("applies include and exclude to %s", (path, expected) => {
    const collection = projectCollection(
      {
        test: {
          include: ["src/**/*.test.ts"],
          exclude: ["**/excluded.test.ts"],
        },
      },
      cwd,
      defaults,
    );
    expect(matchesCollection(resolve(cwd, path), collection)).toBe(expected);
  });

  it("resolves a project root and test directory together", () => {
    const collection = projectCollection(
      { root: "project", test: { dir: "cases" } },
      cwd,
      defaults,
    );
    expect(
      matchesCollection(
        resolve(cwd, "project/cases/value.test.ts"),
        collection,
      ),
    ).toBe(true);
    expect(
      matchesCollection(
        resolve(cwd, "project/other/value.test.ts"),
        collection,
      ),
    ).toBe(false);
  });

  it("applies file filters after collection patterns", () => {
    const collection = {
      ...projectCollection({}, cwd, defaults),
      filters: ["kept"],
    };
    expect(
      matchesCollection(resolve(cwd, "src/kept.test.ts"), collection),
    ).toBe(true);
    expect(
      matchesCollection(resolve(cwd, "src/other.test.ts"), collection),
    ).toBe(false);
  });

  it.each([
    ["src/value.test.ts", [], true],
    ["src/value.test.mjs", [], true],
    ["src/view.test.tsx", [], false],
    ["evals/kept.test.mjs", ["evals/*.test.mjs"], true],
    ["src/kept.test.mjs", ["evals/*.test.mjs"], false],
  ] as const)(
    "matches Node collection for %s with %j",
    (path, patterns, expected) => {
      expect(matchesNodeTest(resolve(cwd, path), cwd, [...patterns])).toBe(
        expected,
      );
    },
  );
});

describe("DOM test placement", () => {
  const baseline = {
    "test-policy/dom-environment": {
      "apps/docs/src/lib/language-choice.test.ts": 1,
    },
  };
  const empty = { projects: [], directives: [], files: [] };

  it("rejects a DOM Vitest project in the docs site", () => {
    const projects = [
      {
        config: "apps/docs/vitest.config.ts",
        name: "dom",
        environment: "happy-dom",
      },
    ];
    expect(domTestErrors({ ...empty, projects }, baseline)).toEqual([
      expect.stringContaining("apps/docs/vitest.config.ts: Vitest project dom"),
    ]);
  });

  it.each(["happy-dom", "./vitest.env.happy-dom-native-response.ts"])(
    "accepts a %s Vitest project in a UI workspace",
    (environment) => {
      const projects = [
        { config: "packages/ui/vitest.config.ts", environment },
      ];
      expect(domTestErrors({ ...empty, projects }, baseline)).toEqual([]);
    },
  );

  it("accepts the baselined docs DOM test", () => {
    const file = "apps/docs/src/lib/language-choice.test.ts";
    const tree = {
      projects: [{ config: "apps/docs/vitest.config.ts" }],
      directives: [{ file, line: 1, environment: "happy-dom" }],
      files: [file],
    };
    expect(domTestErrors(tree, baseline)).toEqual([]);
  });

  it("rejects a DOM environment directive in a new docs test", () => {
    const file = "apps/docs/src/lib/menu.test.ts";
    const tree = {
      projects: [],
      directives: [{ file, line: 1, environment: "jsdom" }],
      files: [file],
    };
    expect(domTestErrors(tree, baseline)).toEqual([
      expect.stringContaining(`${file}:1: jsdom environment`),
    ]);
  });

  it("rejects a component test file in the docs site", () => {
    const file = "apps/docs/src/components/sidebar.test.tsx";
    expect(domTestErrors({ ...empty, files: [file] }, baseline)).toEqual([
      expect.stringContaining(`${file}: docs component test`),
    ]);
  });
});

describe("baseline drift", () => {
  const mock = "zotlit-tests/no-internal-mock";
  const markup = "zotlit-tests/no-markup-assertion";
  const report = (...findings: [code: string, filename: string][]) =>
    JSON.stringify({
      diagnostics: findings.map(([code, filename]) => ({ code, filename })),
    });

  it("counts the findings of an oxlint report by file and rule", () => {
    const counts = countFindings(
      report(
        ["zotlit-tests(no-internal-mock)", "src/a.test.ts"],
        ["zotlit-tests(no-internal-mock)", "src/a.test.ts"],
        ["zotlit-tests(no-markup-assertion)", "src/a.test.ts"],
        ["eslint(no-unused-vars)", "src/b.test.ts"],
      ),
    );
    expect([...counts.get("src/a.test.ts")!]).toEqual([
      [mock, 2],
      [markup, 1],
    ]);
    expect([...counts.get("src/b.test.ts")!]).toEqual([
      ["eslint/no-unused-vars", 1],
    ]);
  });

  const file = "packages/config/oxlint-tests-baseline.json";
  const twice = countFindings(
    report(
      ["zotlit-tests(no-internal-mock)", "src/a.test.ts"],
      ["zotlit-tests(no-internal-mock)", "src/a.test.ts"],
    ),
  );

  it("accepts a baseline whose counts match the findings", () => {
    expect(
      baselineDriftErrors({ [mock]: { "src/a.test.ts": 2 } }, twice),
    ).toEqual([]);
  });

  it("reports a pair that no longer breaches, with its fix", () => {
    expect(
      baselineDriftErrors(
        { [mock]: { "src/a.test.ts": 2 }, [markup]: { "src/a.test.ts": 1 } },
        twice,
      ),
    ).toEqual([
      `${file}: src/a.test.ts no longer breaches ${markup}. Remove its line.`,
    ]);
  });

  it("rejects a listed file with more findings than its count", () => {
    expect(
      baselineDriftErrors({ [mock]: { "src/a.test.ts": 1 } }, twice),
    ).toEqual([
      `src/a.test.ts: 2 findings of ${mock}, above its baseline of 1. Fix the new findings; the baseline count only goes down.`,
    ]);
  });

  it("asks for the lower count when a listed file has fewer findings", () => {
    expect(
      baselineDriftErrors({ [mock]: { "src/a.test.ts": 5 } }, twice),
    ).toEqual([
      `${file}: src/a.test.ts has 2 findings of ${mock}, below its baseline of 5. Set its count to 2.`,
    ]);
  });

  it("asks for a count where a former-format baseline has none", () => {
    expect(
      baselineDriftErrors(
        parseBaseline(JSON.stringify({ "src/a.test.ts": [mock] })),
        twice,
      ),
    ).toEqual([
      `${file}: src/a.test.ts has 2 findings of ${mock}, below its baseline of Infinity. Set its count to 2.`,
    ]);
  });

  it("reads the flat list, the list of rules per file and the counts per rule", () => {
    expect(parseBaseline(JSON.stringify(["src/a.test.ts"]))).toEqual({
      [mock]: { "src/a.test.ts": Infinity },
      "zotlit-tests/no-source-text": { "src/a.test.ts": Infinity },
    });
    expect(
      parseBaseline(JSON.stringify({ "src/a.test.ts": [mock, markup] })),
    ).toEqual({
      [mock]: { "src/a.test.ts": Infinity },
      [markup]: { "src/a.test.ts": Infinity },
    });
    expect(
      parseBaseline(JSON.stringify({ [mock]: { "src/a.test.ts": 2 } })),
    ).toEqual({ [mock]: { "src/a.test.ts": 2 } });
  });

  it("rejects a pair and a count that grew since the merge base", () => {
    const base = { [mock]: { "src/a.test.ts": 2, "src/old.test.ts": 1 } };
    expect(
      baselineGrowthErrors(
        {
          [mock]: {
            "src/a.test.ts": 3,
            "src/b.test.ts": 1,
            "src/new.test.ts": 1,
          },
          [markup]: { "src/c.test.ts": 4 },
        },
        base,
        new Map([["src/new.test.ts", "src/old.test.ts"]]),
      ),
    ).toEqual({
      errors: [
        `${file}: raised the count of src/a.test.ts (${mock}) from 2 to 3`,
        `${file}: added baseline entry src/b.test.ts (${mock})`,
      ],
      newRules: [markup],
    });
  });

  it("accepts each count against a merge base in the former format", () => {
    expect(
      baselineGrowthErrors(
        { [mock]: { "src/a.test.ts": 3 } },
        parseBaseline(JSON.stringify({ "src/a.test.ts": [mock] })),
        new Map(),
      ).errors,
    ).toEqual([]);
  });
});
