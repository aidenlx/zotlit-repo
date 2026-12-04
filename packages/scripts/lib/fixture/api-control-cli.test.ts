import { expect, it } from "vitest";
import yargs from "yargs";

import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  API_OPERATIONS,
  startFakeZoteroServer,
} from "@zotlit/web-library/fake-zotero-api/server";

import { withApiControlCommand } from "./api-control-cli.ts";

it("controls pauses and keys through the CLI and exposes the same operations on the control page", async () => {
  const api = new FakeZoteroApi({ userID: 100, username: "reader" });
  api.addKey("reader-key", { user: { library: true } });
  await using server = await startFakeZoteroServer(api);
  const lines: string[] = [];
  const cli = (operation: string, ...args: string[]) =>
    withApiControlCommand(
      yargs(["api", server.url, operation, ...args]),
      (line) => lines.push(line),
    )
      .exitProcess(false)
      .strict()
      .parseAsync();
  const get = () =>
    fetch(`${server.url}/keys/current`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": "reader-key" },
    });
  const page = await fetch(`${server.url}/__fixture/library`);
  expect(page.status).toBe(200);
  const html = await page.text();
  for (const operation of API_OPERATIONS)
    expect(html).toContain(`value="${operation}"`);
  expect(html).toContain("/__fixture/api-control");
  await cli("state");
  expect(JSON.parse(lines.at(-1)!)).toEqual({
    held: false,
    accounts: [{ userID: 100, username: "reader", keys: ["reader-key"] }],
  });
  await cli("backoff", "--seconds", "17");
  expect((await get()).headers.get("Backoff")).toBe("17");
  await cli("rate-limit", "--key", "reader-key", "--seconds", "11");
  const limited = await get();
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("11");
  await cli("unavailable");
  expect((await get()).status).toBe(503);
  await cli("hold");
  expect(JSON.parse(lines.at(-1)!)).toHaveProperty("held", true);
  await cli("release");
  expect(JSON.parse(lines.at(-1)!)).toHaveProperty("held", false);
  await cli("revoke-key", "--key", "reader-key");
  expect((await get()).status).toBe(403);
  await cli("add-key", "--key", "reader-key", "--user-id", "100");
  expect((await get()).status).toBe(200);
});
