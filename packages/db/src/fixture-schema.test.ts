import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";

const root = mkdtempSync(join(tmpdir(), "zotlit-fixture-schema-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FILE_CHANGE_COUNTER_OFFSET = 24;

it("creates the fixture schema of a new database file in one commit", () => {
  const path = join(root, "zotero.sqlite");
  {
    using sqlite = new DatabaseSync(path);
    createFixtureSchema(sqlite);
  }
  expect(readFileSync(path).readUInt32BE(FILE_CHANGE_COUNTER_OFFSET)).toBe(1);
});
