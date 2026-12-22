import { describe, expect, it } from "vitest";

import { checkGlossaryMap } from "./agent-guide-policy.ts";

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
