import { describe, expect, it } from "vitest";

import {
  checkClaudeImports,
  checkFeatureRecipes,
  checkGlossaryMap,
  checkNoNewAdrs,
  checkNoSubmodules,
} from "./agent-doc-structure.ts";

const read = (texts: Record<string, string>) => (path: string) =>
  texts[path] ?? "";

describe("checkClaudeImports", () => {
  it("passes an AGENTS.md whose sibling CLAUDE.md only imports it", () => {
    expect(
      checkClaudeImports(
        [
          "AGENTS.md",
          "CLAUDE.md",
          "packages/db/AGENTS.md",
          "packages/db/CLAUDE.md",
        ],
        read({
          "CLAUDE.md": "@AGENTS.md\n",
          "packages/db/CLAUDE.md": "@AGENTS.md\n",
        }),
      ),
    ).toEqual([]);
  });

  it("reports a missing CLAUDE.md, a CLAUDE.md with its own text and a CLAUDE.md without AGENTS.md", () => {
    expect(
      checkClaudeImports(
        [
          "apps/a/AGENTS.md",
          "apps/b/AGENTS.md",
          "apps/b/CLAUDE.md",
          "apps/c/CLAUDE.md",
        ],
        read({ "apps/b/CLAUDE.md": "@AGENTS.md\nMore rules.\n" }),
      ),
    ).toEqual([
      "apps/a/AGENTS.md has no sibling CLAUDE.md: add apps/a/CLAUDE.md that holds only the line @AGENTS.md, so Claude sessions load the guide.",
      "apps/b/CLAUDE.md must hold only the line @AGENTS.md: put its instructions in apps/b/AGENTS.md.",
      "apps/c/CLAUDE.md has no sibling AGENTS.md: move its instructions to apps/c/AGENTS.md and keep only the line @AGENTS.md in apps/c/CLAUDE.md.",
    ]);
  });
});

describe("checkGlossaryMap", () => {
  const map = [
    "- [Data](./packages/db/GLOSSARY.md) — terms",
    "- [Gone](./packages/gone/GLOSSARY.md)",
    "- [Guide](docs/agents/domain.md)",
  ];

  it("passes when the map links exactly the tracked glossaries", () => {
    expect(
      checkGlossaryMap(map[0] ?? "", [
        "packages/db/GLOSSARY.md",
        ".agents/skills/teach/GLOSSARY-FORMAT.md",
      ]),
    ).toEqual([]);
  });

  it("reports an unlinked glossary and a link to a glossary that is not tracked", () => {
    expect(
      checkGlossaryMap(map.join("\n"), [
        "packages/db/GLOSSARY.md",
        "apps/zotero/GLOSSARY.md",
      ]),
    ).toEqual([
      "apps/zotero/GLOSSARY.md is a glossary that GLOSSARY-MAP.md does not link: add its context to GLOSSARY-MAP.md.",
      "GLOSSARY-MAP.md links packages/gone/GLOSSARY.md, which is not a tracked glossary: link the glossary that holds the context, or remove the entry.",
    ]);
  });
});

describe("checkNoNewAdrs", () => {
  it("passes the ADRs that the repository keeps", () => {
    expect(
      checkNoNewAdrs([
        "docs/adr/0140-last.md",
        "apps/obsidian/docs/adr/0090-last.md",
        "docs/adr-notes.md",
      ]),
    ).toEqual([]);
  });

  it.each([
    ["a number after the last one", ["docs/adr/0141-new.md"]],
    ["a new ADR directory", ["packages/db/docs/adr/0001-new.md"]],
    ["a name with no number", ["docs/adr/new.md"]],
  ])("refuses %s", (_, tracked) => {
    expect(checkNoNewAdrs(tracked)).toEqual([
      expect.stringContaining(`${tracked[0]} is a new ADR`),
    ]);
  });

  it("refuses a second ADR with a kept number", () => {
    expect(
      checkNoNewAdrs(["docs/adr/0001-first.md", "docs/adr/0001-again.md"]),
    ).toEqual([expect.stringContaining("docs/adr/0001-again.md is a new ADR")]);
  });
});

describe("checkNoSubmodules", () => {
  it("passes plain files and symlinks", () => {
    expect(
      checkNoSubmodules([
        { mode: "100644", path: "AGENTS.md" },
        { mode: "120000", path: ".claude/skills/grilling" },
      ]),
    ).toEqual([]);
  });

  it("reports .gitmodules and a gitlink", () => {
    expect(
      checkNoSubmodules([
        { mode: "100644", path: ".gitmodules" },
        { mode: "160000", path: "packages/pdfjs-dist" },
      ]),
    ).toEqual([
      ".gitmodules: the repository has no submodules (ADR 0082). Vendor upstream files with packages/scripts/scripts/vendor-upstream.ts.",
      "packages/pdfjs-dist is a submodule (ADR 0082): vendor its files with packages/scripts/scripts/vendor-upstream.ts instead.",
    ]);
  });
});

describe("checkFeatureRecipes", () => {
  const dir = ".agents/skills/verify-zotlit-plugin/features";
  const recipe = [
    "# Insert a citation",
    "",
    "The user inserts a citation.",
    "",
    "## Sub-features",
    "",
    "```sh",
    "## not a heading",
    "```",
    "",
    "## How to get to it (user POV)",
    "## Driving it with mise run walk",
    "## Gotchas",
  ].join("\n");

  it("passes recipes that the index lists, each with the four sections in order", () => {
    expect(
      checkFeatureRecipes(
        [`${dir}/README.md`, `${dir}/insert-citation.md`],
        read({
          [`${dir}/README.md`]:
            "- [Insert a citation](./insert-citation.md) covers it.",
          [`${dir}/insert-citation.md`]: recipe,
        }),
      ),
    ).toEqual([]);
  });

  it("passes a recipe that names the Android journey as its tool, and reports an unknown tool", () => {
    const check = (tool: string) =>
      checkFeatureRecipes(
        [`${dir}/README.md`, `${dir}/open-pdf.md`],
        read({
          [`${dir}/README.md`]: "- [Open a PDF](./open-pdf.md) covers it.",
          [`${dir}/open-pdf.md`]: recipe.replace("mise run walk", tool),
        }),
      );
    expect(check("pnpm e2e:mobile")).toEqual([]);
    expect(check("my hands")).toHaveLength(1);
  });

  it("reports a recipe that the index leaves out, a missing opening paragraph and sections out of order", () => {
    expect(
      checkFeatureRecipes(
        [`${dir}/README.md`, `${dir}/search.md`],
        read({
          [`${dir}/README.md`]: "- nothing yet",
          [`${dir}/search.md`]: [
            "# Search",
            "## Gotchas",
            "## Sub-features",
          ].join("\n"),
        }),
      ),
    ).toEqual([
      `${dir}/search.md is a feature recipe that ${dir}/README.md does not list: add a line that links it under "Features" in ${dir}/README.md.`,
      `${dir}/search.md: start the recipe with an H1 title and then one paragraph that says what the user does.`,
      `${dir}/search.md: give the recipe the H2 sections "Sub-features", "How to get to it (user POV)", "Driving it with mise run walk", "Gotchas", in this order and no others ("Driving it with pnpm e2e:mobile" for a recipe of that tool); it has "Gotchas", "Sub-features".`,
    ]);
  });
});
