import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { FAKE_FILE_HOST, FakeZoteroApi, READ_ALL_ACCESS } from "@zotlit/web-library/fake-zotero-api";
import { redirectFileHost, startFakeFileHost, startFakeZoteroServer } from "@zotlit/web-library/fake-zotero-api/server";

import { FILE_SYNC_SOURCE_KEY } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";
import { LIBRARY_SOURCE_KEY, ONLINE_LIBRARY_ROOT_KEY, WEB_API_KEY_SECRET_KEY, WEB_API_URL_KEY } from "@zotlit/plugin-services/obsidian/library-source/storage-keys.ts";
import { adb, addressThePhoneReaches, pageJson, TEST_SECRET_PREFIX } from "./phone.mjs";
import { TEST_VAULT } from "./test-vault.mjs";

const PDF = join(await getWorkspaceRoot(import.meta.dirname), "packages/scripts/lib/fixture/assets/rougier-2014/rougier-2014.pdf");
const KEY = "phone0000000000000000key";
const SECRET = TEST_SECRET_PREFIX + "zotero-key";

/** One paper, First paper of two (R4FRST22), with its PDF and a highlight on page 1. */
async function sampleLibrary() {
  const api = new FakeZoteroApi({ userID: 7_700_101, username: "phone-reader" });
  const bytes = new Uint8Array(await readFile(PDF));
  const common = { relations: {}, dateAdded: "2026-12-01T10:00:00Z", dateModified: "2026-12-01T10:00:00Z" };
  api.user.putItem({ ...common, key: "R4FRST22", itemType: "journalArticle", title: "First paper of two", creators: [{ creatorType: "author", firstName: "Ada", lastName: "Reader" }], date: "2014", tags: [], collections: [] });
  api.user.putItem({ ...common, key: "R4PDF333", itemType: "attachment", parentItem: "R4FRST22", linkMode: "imported_file", title: "Full Text PDF", contentType: "application/pdf", charset: "", filename: "Rougier 2014.pdf", md5: null, mtime: null, tags: [] });
  api.user.updateItem("R4PDF333", { md5: createHash("md5").update(bytes).digest("hex"), mtime: 1 }, { file: { size: bytes.byteLength, bytes } });
  api.user.putItem({ ...common, key: "R4MKHGH2", itemType: "annotation", parentItem: "R4PDF333", annotationType: "highlight", annotationText: "Identify Your Message", annotationComment: "The first rule", annotationColor: "#2ea8e5", annotationPageLabel: "1", annotationSortIndex: "00000|000000|00000", annotationPosition: JSON.stringify({ pageIndex: 0, rects: [[265.833, 611.202, 374.503, 620.019]] }), tags: [{ tag: "figures" }] });
  return api;
}

/**
 * Serves a simulated online library while the script runs, and connects the test vault to it.
 * A new page of Obsidian needs `redirect` again.
 */
export async function serveZotero(device, api) {
  api ??= await sampleLibrary();
  api.addKey(KEY, READ_ALL_ACCESS);
  const advertisedHost = addressThePhoneReaches(device);
  const host = device.platform === "android" ? advertisedHost : "0.0.0.0";
  const servers = [await startFakeZoteroServer(api, { host, advertisedHost }), await startFakeFileHost(api, { host, advertisedHost })];
  for (const server of servers) {
    server.unref();
    if (device.platform !== "android") continue;
    await adb(device, ["reverse", "tcp:" + server.port, "tcp:" + server.port]);
    process.on("exit", () => execFileSync("adb", ["-s", device.serial, "reverse", "--remove", "tcp:" + server.port]));
  }
  const [{ url }, files] = servers;
  const stored = { [WEB_API_URL_KEY]: url, [WEB_API_KEY_SECRET_KEY]: SECRET, [LIBRARY_SOURCE_KEY]: "web-api", [ONLINE_LIBRARY_ROOT_KEY]: "web", [FILE_SYNC_SOURCE_KEY]: "zotero-storage" };
  await pageJson(device, `(() => {
    if (app.vault.getName() !== ${JSON.stringify(TEST_VAULT)}) throw new Error("the simulated library goes only into the vault ${TEST_VAULT}: call vault() first");
    app.secretStorage.setSecret(${JSON.stringify(SECRET)}, ${JSON.stringify(KEY)});
    for (const [key, value] of Object.entries(${JSON.stringify(stored)})) app.saveLocalStorage(key, value);
    return "true"; })()`);
  const redirect = () => pageJson(device, "((" + redirectFileHost + ")(null, " + JSON.stringify({ host: FAKE_FILE_HOST, to: files.url }) + "), 'true')");
  await redirect();
  return { api, redirect };
}
