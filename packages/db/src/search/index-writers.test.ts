import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../../..");

const WRITE =
  /\b(?:(?:insert(?:\s+or\s+\w+)?|replace)\s+into\s+(?:main\.)?itemIndex(?:Items)?\b(?!\s*\(\s*itemIndex\s*\))|(?:update|delete\s+from)\s+(?:main\.)?itemIndex(?:Items)?\b|delete\s+from\s+(?:main\.)?itemIndexPending\b)/iu;

const UNIT_WRITE =
  /\b(?:(?:insert(?:\s+or\s+\w+)?|replace)\s+into|update|delete\s+from)\s+(?:main\.)?unitIndex(?:Units)?\b(?!\s*\(\s*unitIndex\s*\))/iu;

const SKIPPED = new Set([
  "node_modules",
  "dist",
  "__fixtures__",
  ".turbo",
  ".scratch",
]);
const TEST = /\.(?:test|spec|bench|browser-test)\.ts$/u;

const writersOf = (write: RegExp) =>
  ["packages", "apps"]
    .flatMap(sourceFiles)
    .filter((path) => write.test(readFileSync(join(ROOT, path), "utf8")))
    .map((path) => path.split("\\").join("/"))
    .toSorted();

function sourceFiles(directory: string): string[] {
  return readdirSync(join(ROOT, directory), { withFileTypes: true }).flatMap(
    (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory())
        return SKIPPED.has(entry.name) ? [] : sourceFiles(path);
      return entry.name.endsWith(".ts") && !TEST.test(entry.name) ? [path] : [];
    },
  );
}

it("writes the Item Index records, key rows and queue removals only in src/search/records.ts and the replica writer", () => {
  expect(
    writersOf(WRITE),
    "Write a record, a key row or a queue removal of the Item Index through writeSearchRecords in packages/db/src/search/records.ts. The replica writer writes the same records, and replica-search-rows.test.ts of zotero-reads compares the two.",
  ).toEqual([
    "packages/db/src/replica/close.ts",
    "packages/db/src/replica/writer.ts",
    "packages/db/src/search/records.ts",
  ]);
});

it("writes the units of the unit index only in src/search/units.ts", () => {
  expect(
    writersOf(UNIT_WRITE),
    "Write a unit through writeUnits or writeUnitStep in packages/db/src/search/units.ts, so that the replica and the local index follow one rule.",
  ).toEqual(["packages/db/src/search/units.ts"]);
});
