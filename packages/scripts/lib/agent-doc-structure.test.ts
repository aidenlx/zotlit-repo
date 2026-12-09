import { describe, expect, it } from "vitest";

import {
  checkAdrNames,
  checkClaudeImports,
  checkGlossaryMap,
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

describe("checkAdrNames", () => {
  it("passes numbered kebab-case ADRs, with numbers unique per directory", () => {
    expect(
      checkAdrNames([
        "docs/adr/0001-first.md",
        "docs/adr/0002-second-decision.md",
        "apps/obsidian/docs/adr/0001-first.md",
        "docs/adr-notes.md",
      ]),
    ).toEqual([]);
  });

  it("reports a malformed name and a reused number", () => {
    expect(
      checkAdrNames([
        "docs/adr/0001-first.md",
        "docs/adr/0001-again.md",
        "apps/docs/docs/adr/12-Short.md",
      ]),
    ).toEqual([
      "docs/adr/0001-again.md has the number 0001 of docs/adr/0001-first.md: give it the next free number of docs/adr.",
      "apps/docs/docs/adr/12-Short.md: name an ADR NNNN-kebab-case-title.md, with the next free four-digit number of apps/docs/docs/adr.",
    ]);
  });
});

describe("checkNoSubmodules", () => {
  it("passes plain files and symlinks", () => {
    expect(
      checkNoSubmodules([
        { mode: "100644", path: "AGENTS.md" },
        { mode: "120000", path: ".claude/skills/wayfinder" },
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
