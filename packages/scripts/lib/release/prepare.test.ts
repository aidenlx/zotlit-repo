import { describe, expect, it } from "vitest";

import {
  changeSubjects,
  packBump,
  releasePrBody,
  changelogText,
} from "./prepare.ts";

describe("packBump", () => {
  it.each([
    {
      name: "the next beta of a beta",
      current: "1.0.0-beta.0",
      line: "beta",
      next: "1.0.0-beta.1",
    },
    {
      name: "a beta after a stable version",
      current: "1.0.0",
      line: "beta",
      next: "1.0.1-beta.0",
    },
    {
      name: "the stable version of a beta",
      current: "1.0.0-beta.3",
      line: "stable",
      next: "1.0.0",
    },
    {
      name: "a patch of a stable version",
      current: "1.0.0",
      line: "stable",
      next: "1.0.1",
    },
  ] as const)("gives $name", ({ current, line, next }) => {
    expect(packBump(current, line)).toBe(next);
  });
});

describe("releasePrBody", () => {
  const body = releasePrBody({
    base: "next",
    bumps: [
      {
        product: "obsidian",
        display: "@zotlit/obsidian",
        current: "2.3.0-beta.0",
        next: "2.3.0-beta.1",
      },
      {
        product: "resources",
        display: "@zotlit/resources",
        current: "1.0.0-beta.0",
        next: "1.0.0-beta.1",
        reason: "the Search Tokenizer changed since resources-1.0.0-beta.0",
      },
    ],
    changelog: { version: "2.3.0-beta.1", text: "## New\n\n- A feature.\n" },
    commits: ["feat(account): sign in"],
    evidence: [
      {
        name: "Nightly Test Run",
        conclusion: "success",
        url: "https://example.com/run",
        headSha: "0123456789abcdef",
      },
    ],
  });

  it("names each version, its line and npm dist-tag, and why it ships", () => {
    expect(body).toContain(
      "| @zotlit/obsidian | 2.3.0-beta.0 | 2.3.0-beta.1 | beta (npm `beta`) | requested |",
    );
    expect(body).toContain(
      "| @zotlit/resources | 1.0.0-beta.0 | 1.0.0-beta.1 | beta (npm `beta`) | the Search Tokenizer changed since resources-1.0.0-beta.0 |",
    );
  });

  it("carries the changelog entry, the commits and the nightly evidence", () => {
    expect(body).toContain("- A feature.");
    expect(body).toContain("- feat(account): sign in");
    expect(body).toContain(
      "- Nightly Test Run: success on 0123456789ab (https://example.com/run)",
    );
  });

  it("lists the first 100 commits and counts the rest", () => {
    const many = releasePrBody({
      base: "next",
      bumps: [],
      changelog: undefined,
      commits: Array.from({ length: 103 }, (_, index) => `fix: ${index}`),
      evidence: [],
    });
    expect(many).toContain("- fix: 99\n- and 3 more");
    expect(many).not.toContain("- fix: 100");
  });

  it("asks for a changelog entry when the docs have none", () => {
    expect(
      releasePrBody({
        base: "stable",
        bumps: [],
        changelog: undefined,
        commits: [],
        evidence: [],
      }),
    ).toContain("The docs have no changelog entry for this version.");
  });
});

describe("changelogText", () => {
  it("drops the frontmatter and the imports of an entry", () => {
    expect(
      changelogText('---\ntitle: x\n---\nimport { m } from "#m";\n\nBody\n'),
    ).toBe("\nBody\n");
  });
});

describe("changeSubjects", () => {
  it("keeps features, fixes and performance changes", () => {
    expect(
      changeSubjects(
        "feat(a): one\nchore: two\nfix!: three\ntest(e2e): four\nperf: five",
      ),
    ).toEqual(["feat(a): one", "fix!: three", "perf: five"]);
  });
});
