import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import {
  PRISTINE_SCHEMA_VERSIONS,
  readSchemaVersions,
  writePristineDatabase,
} from "./pristine.ts";
import { prepareForZotero9 } from "./zotero-9.ts";

it.each([
  { version: "9.0.3", compatibility: 7, fulltextTables: 2, valueColumns: 2 },
  {
    version: "11.0",
    compatibility: PRISTINE_SCHEMA_VERSIONS.compatibility,
    fulltextTables: 0,
    valueColumns: 3,
  },
])(
  "lets Zotero $version open the Fixture database",
  async ({ version, compatibility, fulltextTables, valueColumns }) => {
    const root = await mkdtemp(join(tmpdir(), "zotlit-zotero-9-"));
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    for (const app of ["app", "Contents/Resources/app"]) {
      await mkdir(join(root, app), { recursive: true });
      await writeFile(
        join(root, app, "application.ini"),
        `[App]\nName=Zotero\nVersion=${version}\n`,
      );
    }
    const databasePath = join(root, "zotero.sqlite");
    await writePristineDatabase(databasePath);

    await prepareForZotero9(root, root);
    await prepareForZotero9(root, root);

    using db = new DatabaseSync(databasePath);
    expect(readSchemaVersions(db).compatibility).toBe(compatibility);
    expect(
      db
        .prepare(
          "select name from sqlite_schema where name in ('fulltextWords', 'fulltextItemWords')",
        )
        .all(),
    ).toHaveLength(fulltextTables);
    expect(
      db.prepare("select name from pragma_table_info('itemDataValues')").all(),
    ).toHaveLength(valueColumns);
  },
);
