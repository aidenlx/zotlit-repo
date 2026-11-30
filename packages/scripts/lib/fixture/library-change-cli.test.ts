import { expect, it } from "vitest";
import yargs from "yargs";

import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  LIBRARY_OPERATIONS,
  startFakeZoteroServer,
} from "@zotlit/web-library/fake-zotero-api/server";

import { withLibraryChangeCommand } from "./library-change-cli.ts";

it("changes a running Fixture through the command and exposes the same operations on its control page", async () => {
  const api = new FakeZoteroApi({ userID: 100, username: "reader" });
  api.addKey("reader-key", { user: { library: true } });
  await using server = await startFakeZoteroServer(api);
  const lines: string[] = [];
  const cli = (args: string[]) =>
    withLibraryChangeCommand(yargs(args), (line) => lines.push(line))
      .exitProcess(false)
      .strict()
      .parseAsync();
  await cli([
    "change",
    server.url,
    "user",
    "100",
    "add-item",
    "NEWBOOK1",
    '{"itemType":"book","title":"From the command"}',
  ]);
  expect(lines).toEqual(['{"version":1}']);
  const page = await fetch(`${server.url}/__fixture/library`);
  expect(page.status).toBe(200);
  expect(page.headers.get("Content-Type")).toContain("text/html");
  const html = await page.text();
  for (const operation of LIBRARY_OPERATIONS)
    expect(html).toContain(`value="${operation}"`);
  expect(html).toContain("/__fixture/library-change");
  expect(html).toContain("/__fixture/library-state");
  const state = await fetch(`${server.url}/__fixture/library-state`);
  expect(await state.json()).toEqual([
    {
      ref: { type: "user", id: 100 },
      name: "reader",
      version: 1,
      items: [{ key: "NEWBOOK1", label: "From the command" }],
      collections: [],
    },
  ]);
  const change = await fetch(`${server.url}/__fixture/library-change`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      library: { type: "user", id: 100 },
      operation: "edit-item",
      key: "NEWBOOK1",
      fields: { title: "From the page" },
    }),
  });
  expect(await change.json()).toEqual({ version: 2 });
  const response = await fetch(`${server.url}/users/100/items?since=1`, {
    headers: { "Zotero-API-Version": "3", "Zotero-API-Key": "reader-key" },
  });
  expect(response.headers.get("Last-Modified-Version")).toBe("2");
  expect(await response.json()).toMatchObject([
    { key: "NEWBOOK1", version: 2, data: { title: "From the page" } },
  ]);
});
