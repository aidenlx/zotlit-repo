import { describe, expect, it } from "vitest";

import {
  changelogText,
  changeSubjects,
  nightlyLine,
  packBump,
  recoverySteps,
  releasePrBody,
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

describe("recoverySteps", () => {
  const steps = (pushed: boolean) =>
    recoverySteps({
      base: "stable",
      branch: "release/obsidian-2.3.1",
      createPullRequest: "gh pr create --base stable",
      pushed,
    })
      .split("\n")
      .filter((line) => line.startsWith("  "));

  it("pushes the branch and opens the pull request, or deletes the local branch, after a failed push", () => {
    expect(steps(false)).toEqual([
      "  git push -u origin release/obsidian-2.3.1",
      "  gh pr create --base stable",
      "  git switch stable && git branch -D release/obsidian-2.3.1",
    ]);
  });

  it("opens the pull request, or deletes the branch here and on origin, after a push that passed", () => {
    expect(steps(true)).toEqual([
      "  gh pr create --base stable",
      "  git switch stable && git branch -D release/obsidian-2.3.1",
      "  git push origin --delete release/obsidian-2.3.1",
    ]);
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
    changelog: {
      kind: "entry",
      version: "2.3.0-beta.1",
      text: "## New\n\n- A feature.\n",
    },
    commits: [
      {
        display: "@zotlit/obsidian",
        since: "2.3.0-beta.0",
        subjects: ["feat(account): sign in"],
      },
      { display: "@zotlit/resources", since: undefined, subjects: [] },
    ],
    evidence: [
      "- Nightly Test Run on `next`: success on 0123456789ab (https://example.com/run)",
    ],
  });

  it("names each version, its line, and why it ships", () => {
    expect(body).toContain(
      "| @zotlit/obsidian | 2.3.0-beta.0 | 2.3.0-beta.1 | beta | requested |",
    );
    expect(body).toContain(
      "| @zotlit/resources | 1.0.0-beta.0 | 1.0.0-beta.1 | beta | the Search Tokenizer changed since resources-1.0.0-beta.0 |",
    );
  });

  it("carries the changelog entry, the commits of each product and the evidence", () => {
    expect(body).toContain("- A feature.");
    expect(body).toContain("@zotlit/obsidian: commits since 2.3.0-beta.0 (1)");
    expect(body).toContain("- feat(account): sign in");
    expect(body).toContain(
      "@zotlit/resources: no earlier release tag, so no commit list.",
    );
    expect(body).toContain("- Nightly Test Run on `next`: success");
  });

  it("lists the first 100 commits and counts the rest", () => {
    const many = releasePrBody({
      base: "next",
      bumps: [],
      changelog: { kind: "no-zotlit" },
      commits: [
        {
          display: "@zotlit/zotero",
          since: "zt-2.3.0-beta.0",
          subjects: Array.from({ length: 103 }, (_, index) => `fix: ${index}`),
        },
      ],
      evidence: [],
    });
    expect(many).toContain("- fix: 99\n- and 3 more");
    expect(many).not.toContain("- fix: 100");
  });

  it("asks for the entry of a ZotLit version that the docs lack", () => {
    expect(
      releasePrBody({
        base: "next",
        bumps: [],
        changelog: { kind: "missing", version: "2.3.0-beta.2" },
        commits: [],
        evidence: [],
      }),
    ).toContain("The docs have no changelog entry for ZotLit 2.3.0-beta.2.");
  });

  it("says that a release without a ZotLit version has no changelog entry by design", () => {
    expect(
      releasePrBody({
        base: "next",
        bumps: [],
        changelog: { kind: "no-zotlit" },
        commits: [],
        evidence: [],
      }),
    ).toContain("This release has no new ZotLit version");
  });
});

describe("nightlyLine", () => {
  it("tells a run, no run and a failed lookup apart", () => {
    expect(
      nightlyLine("Nightly Test Run", "next", {
        kind: "run",
        conclusion: "failure",
        url: "u",
        headSha: "0123456789abcdef",
      }),
    ).toBe("- Nightly Test Run on `next`: failure on 0123456789ab (u)");
    expect(nightlyLine("Nightly Test Run", "next", { kind: "none" })).toBe(
      "- Nightly Test Run: no run on `next` yet.",
    );
    expect(
      nightlyLine("Nightly Test Run", "next", {
        kind: "error",
        detail: "HTTP 401",
      }),
    ).toBe(
      "- Nightly Test Run: unknown, because `gh run list` failed. Run it to see the error.",
    );
  });
});

describe("changelogText", () => {
  const messages = {
    item_search_index_building:
      "Preparing search: {done} of {total} items done.",
    settings_search_index_name: "Search index",
    command_insert_citation_name: "Insert citation",
    docs_settings: "Settings",
    zotero: { menu: { label: "Update from Zotero" } },
  };

  it("drops the frontmatter and the imports of an entry", () => {
    expect(
      changelogText(
        '---\ntitle: x\n---\nimport { m } from "#m";\n\nBody\n',
        messages,
      ),
    ).toBe("\nBody\n");
  });

  it("writes each interface label as its English text, with its values", () => {
    expect(
      changelogText(
        [
          "> <UiLabel name={m.item_search_index_building({ done: 120, total: 7000 })} />",
          "Run <Command inline name={m.command_insert_citation_name()} />.",
          "Open <SettingsPath page={m.settings_search_index_name()} />.",
          '<UiLabel name={m["zotero.menu.label"]()} /> and <UiLabel name={m["zotero.gone"]()} />',
          "<Command inline>ZotLit: Open</Command>",
          '<Callout type="info" title="Version requirements">',
          "- Obsidian 1.14.5.",
          "</Callout>",
        ].join("\n"),
        messages,
      ),
    ).toBe(
      [
        "> **Preparing search: 120 of 7000 items done.**",
        "Run **Insert citation**.",
        "Open **Settings > ZotLit > Search index**.",
        "**Update from Zotero** and **`zotero.gone`**",
        "**ZotLit: Open**",
        "**Version requirements**",
        "- Obsidian 1.14.5.",
        "",
      ].join("\n"),
    );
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
