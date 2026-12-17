import { describe, expect, it } from "vitest";

import { checkGlossaryMap, checkNoNewAdrs } from "./agent-guide-policy.ts";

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
