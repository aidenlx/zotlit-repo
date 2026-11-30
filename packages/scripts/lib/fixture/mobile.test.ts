import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";

import { getFixtureLayout } from "./layout.ts";
import {
  MOBILE_FIXTURE_ACCOUNT,
  MOBILE_FIXTURE_KEY,
  serveMobileFixture,
} from "./mobile.ts";

import { getWorkspaceRoot } from "#package-roots";

it("builds and serves the Fixture library, keeping the account and key across restarts", async () => {
  const scratch = join(await getWorkspaceRoot(import.meta.dirname), ".scratch");
  await mkdir(scratch, { recursive: true });
  const layout = getFixtureLayout(
    await mkdtemp(join(scratch, "mobile-fixture-test-")),
  );
  try {
    const lines: string[] = [];
    const start = () => serveMobileFixture(layout, (line) => lines.push(line));
    let firstRecords;
    {
      await using server = await start();
      expect(lines).toEqual([
        JSON.stringify({
          address: server.url,
          key: MOBILE_FIXTURE_KEY,
          account: MOBILE_FIXTURE_ACCOUNT,
        }),
      ]);
      const get = async (path: string) => {
        const response = await fetch(`${server.url}${path}`, {
          headers: {
            "Zotero-API-Key": MOBILE_FIXTURE_KEY,
            "Zotero-API-Version": "3",
          },
        });
        expect(response.status).toBe(200);
        return response.json();
      };
      expect(await get("/keys/current")).toMatchObject(MOBILE_FIXTURE_ACCOUNT);
      const sqlite = new DatabaseSync(layout.databasePath, { readOnly: true });
      try {
        firstRecords = exportWebApiLibraries(sqlite, MOBILE_FIXTURE_ACCOUNT);
      } finally {
        sqlite.close();
      }
      expect(
        await get(
          `/users/${MOBILE_FIXTURE_ACCOUNT.userID}/groups?format=versions`,
        ),
      ).toEqual(
        Object.fromEntries(
          firstRecords.flatMap(({ group }) =>
            group ? [[group.id, group.version]] : [],
          ),
        ),
      );
      for (const { library, items, collections } of firstRecords) {
        const base = `/${library.type === "user" ? "users" : "groups"}/${library.id}`;
        expect(
          await get(`${base}/items?format=versions&includeTrashed=1`),
        ).toEqual(
          Object.fromEntries(
            items.map(({ key, version }) => [key, Math.max(version, 1)]),
          ),
        );
        expect(await get(`${base}/collections?format=versions`)).toEqual(
          Object.fromEntries(
            collections.map(({ key, version }) => [key, Math.max(version, 1)]),
          ),
        );
      }
    }
    const sqlite = new DatabaseSync(layout.databasePath);
    try {
      sqlite.exec(
        "update itemDataValues set value = 'A changed Fixture title' where value = 'Alpha of the shared reading group'",
      );
    } finally {
      sqlite.close();
    }
    await using restarted = await start();
    expect(lines[1]).toBe(
      JSON.stringify({
        address: restarted.url,
        key: MOBILE_FIXTURE_KEY,
        account: MOBILE_FIXTURE_ACCOUNT,
      }),
    );
    expect(lines).toHaveLength(2);
    const response = await fetch(
      `${restarted.url}/groups/4200309/items?itemKey=AAAAAAAA`,
      {
        headers: {
          "Zotero-API-Key": MOBILE_FIXTURE_KEY,
          "Zotero-API-Version": "3",
        },
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject([
      { data: { title: "A changed Fixture title" } },
    ]);
  } finally {
    await rm(layout.root, { recursive: true, force: true });
  }
});
