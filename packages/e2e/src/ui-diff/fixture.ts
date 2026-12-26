import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  buildFixture,
  getFixtureLayout,
  selectScopeCase,
} from "@zotlit/scripts/fixture";

import {
  DIRS,
  ENABLED_PLUGINS,
  OFFLINE_ZOTERO_PORT,
  OUT_ROOT,
  SCOPE_CASE,
  VAULT_CASE,
} from "./paths.ts";

export interface FixtureIdentity {
  vaultCase: string;
  scopeCase: string;
  sqliteSha256: string;
}

const MARK = "ui-diff-fixture.json";

export async function buildUiFixture(): Promise<FixtureIdentity> {
  const empty = join(OUT_ROOT, "no-bundle");
  await rm(DIRS.fixture, { recursive: true, force: true });
  await mkdir(empty, { recursive: true });
  const layout = getFixtureLayout(DIRS.fixture);
  await buildFixture(layout, {
    scopeCase: SCOPE_CASE,
    vaultCase: VAULT_CASE,
    plugins: ENABLED_PLUGINS.map((id) => ({ id, bundleDir: empty })),
    installed: ["zotlit-resources", "zotlit-reader-pack"].map((id) => ({
      id,
      bundleDir: empty,
    })),
    zoteroHttpPort: OFFLINE_ZOTERO_PORT,
  });
  await selectScopeCase(layout, SCOPE_CASE);
  const db = await readFile(join(DIRS.fixture, "zotero-data", "zotero.sqlite"));
  const identity: FixtureIdentity = {
    vaultCase: VAULT_CASE,
    scopeCase: SCOPE_CASE,
    sqliteSha256: createHash("sha256").update(db).digest("hex").slice(0, 16),
  };
  await writeFile(join(DIRS.fixture, MARK), JSON.stringify(identity, null, 2));
  return identity;
}

export async function readFixture(): Promise<FixtureIdentity | undefined> {
  return readFile(join(DIRS.fixture, MARK), "utf8").then(
    (text) => JSON.parse(text) as FixtureIdentity,
    () => undefined,
  );
}
