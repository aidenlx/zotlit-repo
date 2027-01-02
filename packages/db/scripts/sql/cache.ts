import { createHash } from "node:crypto";
import {
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "../..");
// Outside this package: Turborepo also hashes its files through the link in skills/node_modules.
const caches = join(root, "../../node_modules/.cache/zotlit-sql");

const inputsHash = createHash("sha256").update(process.version);
for (const input of [
  ...globSync(["scripts/sql/*.ts", "src/views/*.sql"], {
    cwd: root,
  }).toSorted(),
  "src/pdf-text/ddl.ts",
  "src/replica/schema.ts",
  "src/replica/sync-tables.ts",
  "src/search/ddl.ts",
  "src/search/unit-limits.ts",
  "../config/sql-module.ts",
  "../db-testing/src/scenario/index.ts",
  "../db-testing/node_modules/@zotlit/pristine-zotero/package.json",
  "node_modules/reylo/package.json",
  "node_modules/tsrs/package.json",
])
  inputsHash.update(readFileSync(join(root, input)));
const key = inputsHash.digest("hex");

/** Oxlint starts one mapper for each tsconfig and kills it, so what they share stays on disk. */
export const cacheFile = (name: string) => join(caches, key, name);

/** Mappers write at the same time, so a file gets its name when it is complete. */
export function writeCacheFile(
  name: string,
  write: (draft: string) => void,
): void {
  mkdirSync(join(caches, key), { recursive: true });
  for (const other of readdirSync(caches))
    if (other !== key)
      rmSync(join(caches, other), { recursive: true, force: true });
  const draft = cacheFile(`${name}.${process.pid}`);
  write(draft);
  renameSync(draft, cacheFile(name));
}
