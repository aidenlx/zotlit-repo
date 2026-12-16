import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { connectClient } from "@zotlit/db/client/node";
import {
  followLocalSearchIndex,
  writeLocalSearchStep,
  writeLocalUnitStep,
} from "@zotlit/db/search";
import {
  searchSource,
  withSearchTokenizer,
} from "@zotlit/zotero-reads/__fixtures__/full-text-search.ts";

import type { SearchDatabase } from "#__fixtures__/item-query/search-scenario.ts";

/** The database of the Fixture (docs/fixture.md), the library of the e2e journeys, in memory with the search indexes of ZotLit built. */
export function openFixtureSearchDatabase(): SearchDatabase {
  const root = mkdtempSync(join(tmpdir(), "zotlit-fixture-search-"));
  using stack = new DisposableStack();
  try {
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { buildFixture, getFixtureLayout } from "@zotlit/scripts/fixture";
         await buildFixture(getFixtureLayout(process.argv[1]));`,
        root,
      ],
      {
        cwd: join(import.meta.dirname, "../../../../scripts"),
        stdio: "pipe",
      },
    );
    const sqlite = stack.adopt(
      new DatabaseSync(":memory:", { allowExtension: true }),
      (opened) => opened.close(),
    );
    sqlite.deserialize(
      readFileSync(join(root, "zotero-data", "zotero.sqlite")),
    );
    withSearchTokenizer(sqlite);
    const db = connectClient(sqlite);
    const follow = followLocalSearchIndex(db, searchSource(db));
    while (writeLocalSearchStep(db, follow, 500) > 0);
    while (writeLocalUnitStep(db) > 0);
    const held = stack.move();
    return { sqlite, db, [Symbol.dispose]: () => held.dispose() };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
