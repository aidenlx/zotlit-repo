import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Server } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";

import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";

import { getFixtureLayout } from "./layout.ts";
import {
  MOBILE_FIXTURE_ACCOUNT,
  MOBILE_FIXTURE_KEY,
  MOBILE_FIXTURE_SECOND_ACCOUNT,
  MOBILE_FIXTURE_SECOND_KEY,
  serveMobileFixture,
} from "./mobile.ts";

import { getWorkspaceRoot } from "#package-roots";

it("lists the device connection options in command help", () => {
  const help = execFileSync(
    process.execPath,
    [join(import.meta.dirname, "../../scripts/fixture.ts"), "mobile", "--help"],
    { encoding: "utf8" },
  );
  for (const option of ["--host", "--port", "--advertise", "--tunnel"]) {
    expect(help).toContain(option);
  }
});

async function prepareFixture() {
  const scratch = join(await getWorkspaceRoot(import.meta.dirname), ".scratch");
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, "mobile-fixture-test-"));
  const layout = getFixtureLayout(join(root, "fixture"));
  const lines: string[] = [];
  const bundles = [
    { id: "zotlit", bundleDir: join(root, "zotlit-dev") },
    { id: "zotlit-resources", bundleDir: join(root, "resources-dev") },
  ];
  for (const { id, bundleDir } of bundles) {
    await mkdir(bundleDir, { recursive: true });
    await writeFile(join(bundleDir, "main.js"), id);
    await writeFile(join(bundleDir, "manifest.json"), JSON.stringify({ id }));
  }
  return { root, layout, bundles, lines };
}

it("builds and serves the Fixture library, keeping the account and key across restarts", async () => {
  const { root, layout, bundles, lines } = await prepareFixture();
  try {
    const start = () =>
      serveMobileFixture(layout, bundles, {
        writeLine: (line) => lines.push(line),
      });
    let firstRecords;
    {
      await using server = await start();
      expect(lines[0]).toBe(
        JSON.stringify({
          address: server.url,
          key: MOBILE_FIXTURE_KEY,
          account: MOBILE_FIXTURE_ACCOUNT,
        }),
      );
      expect(new URL(server.url).hostname).toBe("127.0.0.1");
      expect(lines).toContain(`Fixture Web API: ${server.url}`);
      expect(lines).toContain(
        `Phone vault: ${join(layout.root, "zt-mobile-fixture-vault")}`,
      );
      expect(lines.join("\n")).toContain("adb push");
      expect(lines.join("\n")).toContain("iOS Simulator");
      expect(lines.join("\n")).toContain("synced folder");
      const vault = join(layout.root, "zt-mobile-fixture-vault");
      const config = join(vault, ".obsidian");
      const plugins = join(config, "plugins");
      expect(
        JSON.parse(
          await readFile(join(config, "community-plugins.json"), "utf8"),
        ),
      ).toEqual(["zotlit"]);
      for (const { id } of bundles) {
        expect(await readFile(join(plugins, id, "main.js"), "utf8")).toBe(id);
        expect(
          JSON.parse(
            await readFile(join(plugins, id, "manifest.json"), "utf8"),
          ),
        ).toEqual({ id });
      }
      expect(
        JSON.parse(
          await readFile(
            join(plugins, "zotlit", "mobile-fixture-setup.json"),
            "utf8",
          ),
        ),
      ).toEqual({
        address: server.url,
        key: MOBILE_FIXTURE_KEY,
      });
      expect(await readFile(join(vault, "online-library.md"), "utf8")).toBe(
        await readFile(join(layout.vaultDir, "online-library.md"), "utf8"),
      );
      await expect(
        readFile(join(layout.pluginDir, "mobile-fixture-setup.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(join(plugins, "zotlit", "data.json"), "utf8")).toBe(
        await readFile(layout.pluginDataPath, "utf8"),
      );
      await expect(
        readFile(join(plugins, "hot-reload", "main.js")),
      ).rejects.toMatchObject({ code: "ENOENT" });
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
      const getOther = async (path: string) => {
        const response = await fetch(`${server.url}${path}`, {
          headers: {
            "Zotero-API-Key": MOBILE_FIXTURE_SECOND_KEY,
            "Zotero-API-Version": "3",
          },
        });
        expect(response.status).toBe(200);
        return response.json();
      };
      expect(await getOther("/keys/current")).toMatchObject(
        MOBILE_FIXTURE_SECOND_ACCOUNT,
      );
      expect(
        await getOther(
          `/users/${MOBILE_FIXTURE_SECOND_ACCOUNT.userID}/items?format=versions&includeTrashed=1`,
        ),
      ).toEqual(
        await get(
          `/users/${MOBILE_FIXTURE_ACCOUNT.userID}/items?format=versions&includeTrashed=1`,
        ),
      );
      expect(
        await getOther(
          `/users/${MOBILE_FIXTURE_SECOND_ACCOUNT.userID}/groups?format=versions`,
        ),
      ).toEqual({});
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
    lines.length = 0;
    await using restarted = await start();
    expect(lines[0]).toBe(
      JSON.stringify({
        address: restarted.url,
        key: MOBILE_FIXTURE_KEY,
        account: MOBILE_FIXTURE_ACCOUNT,
      }),
    );
    expect(
      JSON.parse(
        await readFile(
          join(
            layout.root,
            "zt-mobile-fixture-vault",
            ".obsidian",
            "plugins",
            "zotlit",
            "mobile-fixture-setup.json",
          ),
          "utf8",
        ),
      ),
    ).toEqual({
      address: restarted.url,
      key: MOBILE_FIXTURE_KEY,
    });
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
    await rm(root, { recursive: true, force: true });
  }
});

it("advertises a LAN address, an emulator address and an external HTTPS origin", async () => {
  const { root, layout, bundles, lines } = await prepareFixture();
  try {
    const headers = {
      "Zotero-API-Key": MOBILE_FIXTURE_KEY,
      "Zotero-API-Version": "3",
    };
    const verifyAddress = async (address: string) => {
      expect(JSON.parse(lines[0] ?? "")).toMatchObject({ address });
      expect(lines).toContain(`Fixture Web API: ${address}`);
      expect(
        JSON.parse(
          await readFile(
            join(
              layout.root,
              "zt-mobile-fixture-vault",
              ".obsidian",
              "plugins",
              "zotlit",
              "mobile-fixture-setup.json",
            ),
            "utf8",
          ),
        ),
      ).toEqual({ address, key: MOBILE_FIXTURE_KEY });
    };

    let port: number;
    {
      using boundAddress = vi.spyOn(Server.prototype, "address");
      await using lan = await serveMobileFixture(layout, bundles, {
        writeLine: (line) => lines.push(line),
        host: "0.0.0.0",
      });
      expect(boundAddress).toHaveReturnedWith({
        address: "0.0.0.0",
        family: "IPv4",
        port: lan.port,
      });
      const addresses = Object.values(networkInterfaces()).flatMap(
        (entries) => entries ?? [],
      );
      expect(addresses).toContainEqual(
        expect.objectContaining({
          address: new URL(lan.url).hostname,
          family: "IPv4",
          internal: false,
        }),
      );
      await verifyAddress(lan.url);
      port = lan.port;
      const response = await fetch(`http://127.0.0.1:${port}/keys/current`, {
        headers,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject(MOBILE_FIXTURE_ACCOUNT);
    }

    lines.length = 0;
    {
      await using emulator = await serveMobileFixture(layout, bundles, {
        writeLine: (line) => lines.push(line),
        advertise: "10.0.2.2",
        port,
      });
      await verifyAddress(`http://10.0.2.2:${port}`);
      const response = await fetch(
        `http://127.0.0.1:${emulator.port}/keys/current`,
        { headers },
      );
      expect(response.status).toBe(200);
    }

    lines.length = 0;
    {
      await using tunnel = await serveMobileFixture(layout, bundles, {
        writeLine: (line) => lines.push(line),
        tunnel: "https://fixture.example.test/",
      });
      await verifyAddress("https://fixture.example.test");
      expect(lines).toContain(
        `Forward the HTTPS tunnel to http://127.0.0.1:${tunnel.port}`,
      );
      const response = await fetch(
        `http://127.0.0.1:${tunnel.port}/users/${MOBILE_FIXTURE_ACCOUNT.userID}/items?limit=1`,
        { headers },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Link")).toContain(
        `<https://fixture.example.test/users/${MOBILE_FIXTURE_ACCOUNT.userID}/items?limit=1&start=1>; rel="next"`,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  "http://fixture.example.test",
  "https://fixture.example.test/subpath",
  "https://fixture.example.test/?query=true",
  "https://user:password@fixture.example.test",
])("rejects a tunnel URL that is not an HTTPS origin: %s", async (tunnel) => {
  const layout = getFixtureLayout("unused");
  await expect(serveMobileFixture(layout, [], { tunnel })).rejects.toThrow(
    "--tunnel must be an HTTPS origin",
  );
});
