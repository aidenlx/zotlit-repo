import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Server } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import yargs from "yargs";

import { exportWebApiLibraries } from "@zotlit/db-testing/web-api";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  requestApiControl,
  requestLibraryChange,
  startFakeZoteroServer,
} from "@zotlit/web-library/fake-zotero-api/server";

import { getFixtureLayout } from "./layout.ts";
import { withMobileFixtureCommands } from "./mobile-cli.ts";
import {
  controlMobileFixture,
  MOBILE_FIXTURE_ACCOUNT,
  MOBILE_FIXTURE_KEY,
  MOBILE_FIXTURE_SECOND_ACCOUNT,
  MOBILE_FIXTURE_SECOND_KEY,
  serveMobileFixture,
} from "./mobile.ts";

import { getWorkspaceRoot } from "#package-roots";

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  networkInterfaces: vi.fn(),
}));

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

it("builds, resets and stops the Fixture library, preserving both accounts and keys across restarts", async () => {
  const { root, layout, bundles, lines } = await prepareFixture();
  try {
    const start = () =>
      serveMobileFixture(layout, bundles, {
        host: "127.0.0.1",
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
      const commandLines: string[] = [];
      const cli = (args: string[]) =>
        withMobileFixtureCommands(yargs(args), layout, {
          resolveBundles: async () => bundles,
          writeLine: (line) => commandLines.push(line),
        })
          .exitProcess(false)
          .strict()
          .parseAsync();
      const base = `/users/${MOBILE_FIXTURE_ACCOUNT.userID}`;
      const paths = [
        "/keys/current",
        "/__fixture/library-state",
        ...firstRecords.flatMap(({ library }) => {
          const prefix = `/${library.type === "user" ? "users" : "groups"}/${library.id}`;
          return [
            `${prefix}/items?format=versions&includeTrashed=1`,
            `${prefix}/collections?format=versions`,
            `${prefix}/deleted?since=0`,
          ];
        }),
        `${base}/items?includeTrashed=1&limit=100`,
        "/groups/4200309/items?itemKey=AAAAAAAA",
      ];
      const before = await Promise.all(paths.map(get));
      await requestLibraryChange(server.url, {
        library: { type: "user", id: MOBILE_FIXTURE_ACCOUNT.userID },
        operation: "add-item",
        key: "NEWBK222",
        fields: { itemType: "book", title: "Temporary book" },
      });
      await requestLibraryChange(server.url, {
        library: { type: "user", id: MOBILE_FIXTURE_ACCOUNT.userID },
        operation: "delete-item",
        key: "NEWBK222",
        fields: {},
      });
      await requestLibraryChange(server.url, {
        library: { type: "group", id: 4200309 },
        operation: "edit-item",
        key: "AAAAAAAA",
        fields: { title: "Temporary group title" },
      });
      expect(await get("/__fixture/library-state")).not.toEqual(before[1]);
      expect(await get(`${base}/deleted?since=0`)).toMatchObject({
        items: ["NEWBK222"],
      });
      const marker = join(plugins, "zotlit", "mobile-fixture-setup.json");
      await rm(marker);
      expect((await fetch(`${server.url}/__fixture/mobile-reset`)).status).toBe(
        404,
      );
      expect(
        (
          await fetch(`${server.url}/__fixture/mobile-reset`, {
            method: "POST",
          })
        ).status,
      ).toBe(415);
      expect(await get("/__fixture/library-state")).not.toEqual(before[1]);
      const control = (operation: Parameters<typeof requestApiControl>[1]) =>
        requestApiControl(server.url, operation);
      const originalState = await control({ operation: "state" });
      await requestLibraryChange(server.url, {
        library: { type: "user", id: MOBILE_FIXTURE_SECOND_ACCOUNT.userID },
        operation: "add-item",
        key: "ATHER222",
        fields: { itemType: "book", title: "Temporary second account book" },
      });
      await control({ operation: "revoke-key", key: MOBILE_FIXTURE_KEY });
      await control({
        operation: "add-key",
        key: "temporary-key",
        userID: MOBILE_FIXTURE_SECOND_ACCOUNT.userID,
      });
      await control({ operation: "backoff", seconds: 30 });
      await control({ operation: "unavailable", seconds: 30 });
      await control({
        operation: "rate-limit",
        key: MOBILE_FIXTURE_SECOND_KEY,
        seconds: 30,
      });
      expect(await control({ operation: "hold" })).toMatchObject({
        held: true,
        accounts: [
          { userID: MOBILE_FIXTURE_ACCOUNT.userID, keys: [] },
          {
            userID: MOBILE_FIXTURE_SECOND_ACCOUNT.userID,
            keys: [MOBILE_FIXTURE_SECOND_KEY, "temporary-key"],
          },
        ],
      });
      const count = server.requests();
      const held = fetch(`${server.url}/keys/current`, {
        headers: {
          "Zotero-API-Key": MOBILE_FIXTURE_SECOND_KEY,
          "Zotero-API-Version": "3",
        },
      });
      await expect.poll(server.requests).toBe(count + 1);
      await cli(["mobile", "reset"]);
      const released = await held;
      expect(released.status).toBe(200);
      expect(released.headers.get("Backoff")).toBeNull();
      expect(await control({ operation: "state" })).toEqual(originalState);
      expect(await Promise.all(paths.map(get))).toEqual(before);
      expect(await getOther("/keys/current")).toMatchObject(
        MOBILE_FIXTURE_SECOND_ACCOUNT,
      );
      expect(
        await getOther(
          `/users/${MOBILE_FIXTURE_SECOND_ACCOUNT.userID}/items?format=versions&includeTrashed=1`,
        ),
      ).toEqual(await get(`${base}/items?format=versions&includeTrashed=1`));
      expect(JSON.parse(await readFile(marker, "utf8"))).toEqual({
        address: server.url,
        key: MOBILE_FIXTURE_KEY,
        reset: true,
      });
      expect(commandLines[0]).toContain("Reset the served library");
      await cli(["mobile", "stop"]);
      expect(commandLines[1]).toBe("Stopped the Mobile Fixture server.");
      await expect(fetch(`${server.url}/keys/current`)).rejects.toThrow();
      await using rebound = await startFakeZoteroServer(
        new FakeZoteroApi(MOBILE_FIXTURE_ACCOUNT),
        { port: Number(new URL(server.url).port) },
      );
      expect(rebound.url).toBe(server.url);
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

it("binds to the LAN by default and advertises a LAN address, an emulator address and an external HTTPS origin", async () => {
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
      await controlMobileFixture(layout, "reset");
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
      ).toEqual({ address, key: MOBILE_FIXTURE_KEY, reset: true });
    };

    let port: number;
    {
      using boundAddress = vi.spyOn(Server.prototype, "address");
      vi.mocked(networkInterfaces).mockReturnValueOnce({
        en0: [
          {
            address: "192.168.1.20",
            netmask: "255.255.255.0",
            family: "IPv4",
            mac: "00:00:00:00:00:00",
            internal: false,
            cidr: "192.168.1.20/24",
          },
        ],
      });
      await withMobileFixtureCommands(yargs(["mobile"]), layout, {
        resolveBundles: async () => bundles,
        writeLine: (line) => lines.push(line),
      })
        .exitProcess(false)
        .strict()
        .parseAsync();
      try {
        const announced: unknown = JSON.parse(lines[0] ?? "");
        const address = new URL(
          typeof announced === "object" &&
            announced !== null &&
            "address" in announced
            ? String(announced.address)
            : "",
        );
        port = Number(address.port);
        expect(boundAddress).toHaveReturnedWith({
          address: "0.0.0.0",
          family: "IPv4",
          port,
        });
        await verifyAddress(`http://192.168.1.20:${port}`);
        const response = await fetch(`http://127.0.0.1:${port}/keys/current`, {
          headers,
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject(MOBILE_FIXTURE_ACCOUNT);
      } finally {
        await controlMobileFixture(layout, "stop");
      }
    }

    lines.length = 0;
    {
      await using emulator = await serveMobileFixture(layout, bundles, {
        writeLine: (line) => lines.push(line),
        advertise: "10.0.2.2",
        port,
      });
      await verifyAddress(`http://10.0.2.2:${port}`);
      expect(lines).toContain(
        `Desktop control page: http://127.0.0.1:${port}/__fixture/library`,
      );
      expect(lines).toContain(
        `Use http://127.0.0.1:${port} for pnpm fixture change and pnpm fixture api on the desktop.`,
      );
      const response = await fetch(
        `http://127.0.0.1:${emulator.port}/keys/current`,
        { headers },
      );
      expect(response.status).toBe(200);
      await controlMobileFixture(layout, "stop");
    }

    lines.length = 0;
    await withMobileFixtureCommands(
      yargs([
        "mobile",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--tunnel",
        "https://fixture.example.test/",
      ]),
      layout,
      {
        resolveBundles: async () => bundles,
        writeLine: (line) => lines.push(line),
      },
    )
      .exitProcess(false)
      .strict()
      .parseAsync();
    try {
      await verifyAddress("https://fixture.example.test");
      expect(lines).toContain(
        `Forward the HTTPS tunnel to http://127.0.0.1:${port}`,
      );
      const response = await fetch(
        `http://127.0.0.1:${port}/users/${MOBILE_FIXTURE_ACCOUNT.userID}/items?limit=1`,
        { headers },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Link")).toContain(
        `<https://fixture.example.test/users/${MOBILE_FIXTURE_ACCOUNT.userID}/items?limit=1&start=1>; rel="next"`,
      );
    } finally {
      await controlMobileFixture(layout, "stop");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("suggests an explicit advertised or loopback address when no LAN address is available", async () => {
  vi.mocked(networkInterfaces).mockReturnValueOnce({});
  const layout = getFixtureLayout("unused");
  await expect(serveMobileFixture(layout, [])).rejects.toThrow(
    "No LAN address found; pass --advertise with the host's Wi-Fi address or --host 127.0.0.1 for loopback only",
  );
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
