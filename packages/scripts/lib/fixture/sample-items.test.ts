import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { getWorkspaceRoot } from "#package-roots";

describe("the committed Sample Items", () => {
  it("hold no Zotero account name", async () => {
    const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
    const sampleDir = join(
      workspaceRoot,
      "packages/notes/src/core/template-preview/samples",
    );
    const accountSegment =
      /https:\/\/www\.zotero\.org\/(?!groups\/)[^/"]+\/items\//;
    const selections = JSON.parse(
      await readFile(join(sampleDir, "selection.json"), "utf8"),
    ) as { id: string }[];

    expect(selections).not.toHaveLength(0);
    for (const { id } of selections)
      expect(
        await readFile(join(sampleDir, "generated", `${id}.json`), "utf8"),
      ).not.toMatch(accountSegment);
  });
});
