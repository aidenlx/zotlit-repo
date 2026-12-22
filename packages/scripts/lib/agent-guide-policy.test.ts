import { describe, expect, it } from "vitest";

import { checkGlossaryMap, checkPolicyLists } from "./agent-guide-policy.ts";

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

describe("checkPolicyLists", () => {
  const standards =
    "# Coding standards\n\n## Policies\n\n- [Logging](policies/logging.md)\n\n## Elsewhere\n\n- [Events](policies/events.md)\n";

  it("reports a policy that the Policies list beside its folder does not link", () => {
    expect(
      checkPolicyLists(
        [
          "CODING_STANDARDS.md",
          "policies/logging.md",
          "apps/reader/CODING_STANDARDS.md",
          "apps/reader/policies/logging.md",
          "apps/reader/policies/events.md",
        ],
        () => standards,
      ),
    ).toEqual([
      'apps/reader/policies/events.md is a policy that apps/reader/CODING_STANDARDS.md does not list: add a line that links it under "Policies" in apps/reader/CODING_STANDARDS.md.',
    ]);
  });

  it("passes a policies folder with no CODING_STANDARDS.md beside it", () => {
    expect(
      checkPolicyLists(
        ["CODING_STANDARDS.md", "packages/ui/policies/events.md"],
        () => standards,
      ),
    ).toEqual([]);
  });
});
