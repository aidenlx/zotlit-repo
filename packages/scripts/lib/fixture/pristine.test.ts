import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { DEFAULT_ZOTERO_VERSION } from "./paired-zotero.ts";
import { writePristineDatabase } from "./pristine.ts";

it("the pristine template comes from the Zotero release that the Paired Zotero runs", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "zotlit-pristine-"));
  try {
    const databasePath = join(workDir, "zotero.sqlite");
    await writePristineDatabase(databasePath);
    using db = new DatabaseSync(databasePath, { readOnly: true });
    const { value } = db
      .prepare(
        "select value from settings where setting = 'client' and key = 'lastVersion'",
      )
      .get() as { value: string };

    expect(
      value,
      `The pristine template comes from Zotero ${value}, and DEFAULT_ZOTERO_VERSION is ${DEFAULT_ZOTERO_VERSION}.` +
        " docs/fixture.md, 'Raise the Zotero release of the Fixture', gives the steps.",
    ).toBe(DEFAULT_ZOTERO_VERSION);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
