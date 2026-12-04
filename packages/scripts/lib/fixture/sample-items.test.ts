import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildFixture } from "./build.ts";
import { getFixtureLayout } from "./layout.ts";
import { generateSampleItems } from "./sample-items.ts";

import { getWorkspaceRoot } from "#package-roots";

describe("generateSampleItems", () => {
  it("holds no Zotero account name in a committed Sample Item", async () => {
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
      expect(await readFile(join(sampleDir, `${id}.json`), "utf8")).not.toMatch(
        accountSegment,
      );
  });

  it("regenerates the four committed samples byte for byte", async () => {
    await using resources = new AsyncDisposableStack();
    const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
    const scratch = join(workspaceRoot, ".scratch");
    await mkdir(scratch, { recursive: true });
    const fixtureRoot = await mkdtemp(join(scratch, "sample-items-test-"));
    resources.defer(() => rm(fixtureRoot, { recursive: true, force: true }));
    const layout = getFixtureLayout(fixtureRoot);
    await buildFixture(layout);
    const databasePath = layout.databasePath;
    const outputDir = await mkdtemp(join(dirname(databasePath), "samples-"));
    resources.defer(() => rm(outputDir, { recursive: true, force: true }));

    const generated = await generateSampleItems({
      databasePath,
      outputDir,
      manifestPath: join(
        workspaceRoot,
        "packages/notes/src/core/template-preview/samples/selection.json",
      ),
    });

    expect(generated.map(({ id }) => id)).toEqual([
      "journal-article",
      "conference-paper",
      "book",
      "thesis",
    ]);
    for (const { id, path } of generated) {
      const committed = join(
        workspaceRoot,
        "packages/notes/src/core/template-preview/samples",
        `${id}.json`,
      );
      expect(await readFile(path, "utf8")).toBe(
        await readFile(committed, "utf8"),
      );
    }
  });
});
