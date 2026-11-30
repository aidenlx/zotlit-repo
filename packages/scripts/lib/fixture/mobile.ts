import { stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import { startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import { buildFixture } from "./build.ts";
import type { FixtureLayout } from "./layout.ts";

export const MOBILE_FIXTURE_ACCOUNT = {
  userID: 7_700_001,
  username: "fixture-reader",
} as const;
export const MOBILE_FIXTURE_KEY = "f17e00000000000000000001";

export async function loadMobileFixture(
  layout: FixtureLayout,
): Promise<FakeZoteroApi> {
  const exists = await stat(layout.databasePath).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
  if (!exists) await buildFixture(layout);
  const sqlite = new DatabaseSync(layout.databasePath, { readOnly: true });
  const api = new FakeZoteroApi(MOBILE_FIXTURE_ACCOUNT);
  try {
    api.loadLibraries(exportWebApiLibraries(sqlite, MOBILE_FIXTURE_ACCOUNT));
  } finally {
    sqlite.close();
  }
  api.addKey(MOBILE_FIXTURE_KEY, {
    user: { library: true, notes: true, files: true, write: false },
    groups: { all: { library: true, write: false } },
  });
  return api;
}

export async function serveMobileFixture(
  layout: FixtureLayout,
  writeLine: (line: string) => void = console.log,
) {
  const api = await loadMobileFixture(layout);
  const server = await startFakeZoteroServer(api);
  writeLine(
    JSON.stringify({
      address: server.url,
      key: MOBILE_FIXTURE_KEY,
      account: MOBILE_FIXTURE_ACCOUNT,
    }),
  );
  return server;
}
