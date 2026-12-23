import { describe, expect, it } from "vitest";

import publicGroup from "@zotlit/zotero-api/fixtures/web-api-public-group.json" with { type: "json" };
import sandbox from "@zotlit/zotero-api/fixtures/web-api-sandbox-user.json" with { type: "json" };
import type {
  Collection as WebApiCollection,
  Group as WebApiGroup,
  Item as WebApiItem,
} from "@zotlit/zotero-api";

import {
  FAKE_FILE_HOST,
  FakeZoteroApi,
  fakeRequestUrl,
} from "./fake-zotero-api.ts";
import { startFakeZoteroServer } from "./fake-zotero-server.ts";
import { selectedApiKey } from "./library-control-page.ts";
import { newApiKey } from "./scenario.ts";
import { arrayContaining } from "@zotlit/shared/__fixtures__/matchers";

const GROUP = publicGroup.group as WebApiGroup;
const ITEMS = publicGroup.items as WebApiItem[];
const COLLECTIONS = publicGroup.collections as WebApiCollection[];
const BASE = "https://api.zotero.org";
const DATASERVER = "zotero/dataserver@f1df956a7abf48fd6447ad3814a5249b8376afe7";

function openApi() {
  const api = new FakeZoteroApi({ userID: 1000001, username: "group-member" });
  const key = newApiKey();
  api.addKey(key, { user: { library: true }, groups: { all: { library: true, write: false } } });
  const group = api.addGroup(GROUP);
  group.load({ library: ITEMS[0]!.library, group: GROUP, collections: COLLECTIONS, items: ITEMS });
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await api.handle(
      new Request(`${BASE}${path}`, {
        headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key, ...headers },
      }),
    );
    const text = await response.text();
    const json = response.headers.get("Content-Type") === "application/json";
    return { response, body: json ? (JSON.parse(text) as unknown) : text || null };
  };
  return { api, key, group, get };
}

function shape(object: WebApiItem | WebApiCollection) {
  return {
    key: object.key,
    version: object.version,
    data: object.data,
    meta: object.meta,
    library: { type: object.library.type, id: object.library.id, name: object.library.name },
  };
}

describe(`the fake Zotero Web API against ${DATASERVER}`, () => {
  it("serves real public-group records in their Web API shape (controllers/ItemsController.php, controllers/CollectionsController.php, controllers/GroupsController.php; Fixture uses stable key order instead of dateModified)", async () => {
    const { get } = openApi();
    const items = await get(`/groups/${GROUP.id}/items?includeTrashed=1`);
    expect(items.response.headers.get("Last-Modified-Version")).toBe("12");
    expect(items.response.headers.get("Total-Results")).toBe("2");
    expect((items.body as WebApiItem[]).map(shape)).toEqual(
      [...ITEMS].sort((a, b) => a.key.localeCompare(b.key)).map(shape),
    );
    const collections = await get(`/groups/${GROUP.id}/collections`);
    expect((collections.body as WebApiCollection[]).map(shape)).toEqual(COLLECTIONS.map(shape));
    const group = await get(`/groups/${GROUP.id}`);
    expect(group.body).toEqual(GROUP);
  });

  it("links the file of an attachment in Zotero storage as the server does: a single file with its name and size, a ZIP with neither, and only for a key that reads the files (model/Item.inc.php:4391-4405, model/Storage.inc.php:45-58, model/Key.inc.php:689-692, model/Permissions.inc.php:81-84)", async () => {
    const recorded = (sandbox.items as WebApiItem[]).find((item) => item.key === "SBX9ABCD")!;
    const api = new FakeZoteroApi({ userID: recorded.library.id, username: "sandbox-reader" });
    const reader = newApiKey();
    const outsider = newApiKey();
    api.addKey(reader, { user: { library: true }, groups: { all: { library: true } } });
    api.addKey(outsider, { user: { library: false }, groups: { all: { library: true } } }, { userID: 1000002, username: "outsider" });
    api.user.load({ library: recorded.library, group: null, collections: [], items: [recorded] });
    const group = api.addGroup({ ...GROUP, data: { ...GROUP.data, libraryReading: "all" } });
    group.putItem(
      { key: "ZIP2SNAP", itemType: "attachment", linkMode: "imported_url", contentType: "text/html", filename: "page.html", md5: "0123456789abcdef0123456789abcdef", mtime: 1700000000000 },
      {},
      { file: { zip: true } },
    );
    group.putItem(
      { key: "LNK2FILE", itemType: "attachment", linkMode: "linked_file", contentType: "application/pdf", path: "/paper.pdf" },
      {},
      { file: { size: 10 } },
    );
    const get = async (key: string, path: string) => {
      const response = await api.handle(new Request(`${BASE}${path}`, { headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key } }));
      return (await response.json()) as WebApiItem[];
    };
    const [served] = await get(reader, `/users/${recorded.library.id}/items`);
    expect(served!.links?.enclosure).toEqual(recorded.links?.enclosure);
    expect(served!.data).toEqual(recorded.data);
    const groupItems = await get(reader, `/groups/${GROUP.id}/items?itemKey=ZIP2SNAP,LNK2FILE`);
    expect(Object.fromEntries(groupItems.map((item) => [item.key, item.links?.enclosure]))).toEqual({
      LNK2FILE: undefined,
      ZIP2SNAP: { type: "text/html", href: `${BASE}/groups/${GROUP.id}/items/ZIP2SNAP/file/view` },
    });
    const [unlinked] = await get(outsider, `/groups/${GROUP.id}/items?itemKey=ZIP2SNAP`);
    expect(unlinked!.links?.enclosure).toBeUndefined();
    group.updateItem("ZIP2SNAP", { title: "Renamed" });
    const [kept] = await get(reader, `/groups/${GROUP.id}/items?itemKey=ZIP2SNAP`);
    expect(kept!.links?.enclosure).toBeDefined();
    group.updateItem("ZIP2SNAP", { md5: null, mtime: null }, { file: null });
    const [removed] = await get(reader, `/groups/${GROUP.id}/items?itemKey=ZIP2SNAP`);
    expect(removed!.links?.enclosure).toBeUndefined();
  });

  it("answers the signed address of a file in Zotero storage, and the file host answers HEAD with its size and GET with the whole file, Range or not, with no CORS (controllers/ItemsController.php:163, 758-761, 797-799, 815-824, model/Attachments.inc.php:56-108; the address answers as application/json and the host as measured on 2026-12-11)", async () => {
    const api = new FakeZoteroApi({ userID: 1000001, username: "reader" });
    const reader = newApiKey();
    const outsider = newApiKey();
    api.addKey(reader, { user: { library: true }, groups: {} });
    // Library access gives file access, except to a group the key's user is
    // not a member of (model/Key.inc.php:153, 689-692, model/Permissions.inc.php:81-84).
    api.addKey(outsider, { groups: { all: { library: true } } }, { userID: 1000002, username: "outsider" });
    const group = api.addGroup({ ...GROUP, data: { ...GROUP.data, libraryReading: "all" } });
    group.putItem(
      { key: "PDF2GRUP", itemType: "attachment", linkMode: "imported_file", contentType: "application/pdf", filename: "group.pdf" },
      {},
      { file: { size: 4 } },
    );
    const bytes = new TextEncoder().encode("%PDF-1.7 stored");
    api.user.putItem(
      { key: "PDF2STOR", itemType: "attachment", linkMode: "imported_file", contentType: "application/pdf", filename: "paper.pdf", md5: "0123456789abcdef0123456789abcdef", mtime: 1700000000000 },
      {},
      { file: { size: bytes.byteLength, bytes } },
    );
    api.user.putItem(
      { key: "LNK2FILE", itemType: "attachment", linkMode: "linked_file", contentType: "application/pdf", path: "/paper.pdf" },
    );
    api.user.putItem({ key: "BOOK2345", itemType: "book" });
    const send = (
      path: string,
      key: string | null,
      { method = "GET", headers = {} }: { method?: string; headers?: Record<string, string> } = {},
    ) =>
      api.handle(
        new Request(path.startsWith("https://") ? path : `${BASE}${path}`, {
          method,
          headers: { "Zotero-API-Version": "3", ...(key === null ? {} : { "Zotero-API-Key": key }), ...headers },
        }),
      );
    const viewUrl = (key: string) => `/users/1000001/items/${key}/file/view/url`;
    const answer = await send(viewUrl("PDF2STOR"), reader);
    const text = await answer.text();
    const address = text.trimEnd();
    const statuses = {
      linked: (await send(viewUrl("LNK2FILE"), reader)).status,
      missing: (await send(viewUrl("MISSING2"), reader)).status,
      notAttachment: (await send(viewUrl("BOOK2345"), reader)).status,
      noFileAccess: (await send(`/groups/${GROUP.id}/items/PDF2GRUP/file/view/url`, outsider)).status,
      noKey: (await send(viewUrl("PDF2STOR"), null)).status,
    };
    const head = await send(address, null, { method: "HEAD" });
    const ranged = await send(address, null, { headers: { Range: "bytes=0-0" } });
    const body = new Uint8Array(await ranged.arrayBuffer());
    expect({
      status: answer.status,
      type: answer.headers.get("Content-Type"),
      newline: text.endsWith("\n"),
      host: new URL(address).origin,
      statuses,
      head: [head.status, head.headers.get("Content-Length"), head.headers.get("Access-Control-Allow-Origin")],
      ranged: [ranged.status, body],
      fileHostRequests: api.requests.filter(({ host }) => host === FAKE_FILE_HOST).map(({ method, key }) => [method, key]),
    }).toEqual({
      status: 200,
      type: "application/json",
      newline: true,
      host: FAKE_FILE_HOST,
      statuses: { linked: 404, missing: 404, notAttachment: 400, noFileAccess: 403, noKey: 404 },
      head: [200, String(bytes.byteLength), null],
      ranged: [200, bytes],
      fileHostRequests: [["HEAD", "absent"], ["GET", "absent"]],
    });
  });

  it("answers versions, since, items/top and the deletion log (tests/remote/tests/3/version.test.js, controllers/DeletedController.php, model/Items.inc.php)", async () => {
    const { get, group } = openApi();
    expect((await get(`/groups/${GROUP.id}/items?format=versions&includeTrashed=1`)).body).toEqual({
      KC6WFG78: 12,
      QK48VF5T: 9,
    });
    expect((await get(`/groups/${GROUP.id}/items/top?format=versions`)).body).toEqual({ KC6WFG78: 12 });
    expect((await get(`/groups/${GROUP.id}/items/top?format=versions&itemKey=QK48VF5T`)).body).toEqual({ KC6WFG78: 12 });
    group.deleteItem("QK48VF5T");
    group.trashItem("KC6WFG78");
    expect((await get(`/groups/${GROUP.id}/items?format=versions&since=12`)).body).toEqual({});
    expect(
      (await get(`/groups/${GROUP.id}/items?format=versions&since=12&includeTrashed=1`)).body,
    ).toEqual({ KC6WFG78: 14 });
    const trash = await get(`/groups/${GROUP.id}/items/trash`);
    expect((trash.body as WebApiItem[]).map(({ key, version }) => ({ key, version }))).toEqual([{ key: "KC6WFG78", version: 14 }]);
    expect(trash.response.headers.get("Last-Modified-Version")).toBe("14");
    expect((await get(`/groups/${GROUP.id}/items?format=versions&includeTrashed=true`)).body).toEqual({ KC6WFG78: 14 });
    expect((await get(`/groups/${GROUP.id}/items/trash?format=versions&since=14`)).body).toEqual({});
    const deleted = await get(`/groups/${GROUP.id}/deleted?since=12`);
    expect(deleted.body).toEqual({
      collections: [],
      searches: [],
      items: ["QK48VF5T"],
      tags: [],
      settings: [],
    });
    expect(deleted.response.headers.get("Last-Modified-Version")).toBe("14");
    expect((await get(`/groups/${GROUP.id}/deleted`)).response.status).toBe(400);
    expect((await get(`/groups/${GROUP.id}/deleted?since=0`)).body).toMatchObject({ items: ["QK48VF5T"] });
    expect((await get(`/groups/${GROUP.id}/deleted?since=13`)).body).toMatchObject({ items: [] });
    expect((await get(`/groups/${GROUP.id}/deleted?since=invalid`)).response.status).toBe(400);
  });

  it("includes deleted collections without includeTrashed (model/Collections.inc.php)", async () => {
    const { get, group } = openApi();
    const [collection] = COLLECTIONS;
    group.putCollection({ ...collection!.data, deleted: true });
    const listed = await get(`/groups/${GROUP.id}/collections`);
    expect((listed.body as WebApiCollection[]).find((entry) => entry.key === collection!.key)?.data.deleted).toBe(true);
    const versions = await get(`/groups/${GROUP.id}/collections?format=versions&since=12`);
    expect(versions.body).toEqual({ [collection!.key]: 13 });
  });

  it("filters items by itemType with || and a negation that also drops annotations (model/Items.inc.php, model/API.inc.php getSearchParamValues)", async () => {
    const { get } = openApi();
    const versions = async (itemType: string) =>
      (await get(`/groups/${GROUP.id}/items?format=versions&itemType=${encodeURIComponent(itemType)}`)).body;
    expect(await versions("note || attachment")).toEqual({ QK48VF5T: 9 });
    expect(await versions("webpage || attachment")).toEqual({ KC6WFG78: 12, QK48VF5T: 9 });
    expect(await versions("annotation")).toEqual({});
    expect(await versions("-attachment")).toEqual({ KC6WFG78: 12 });
  });

  it("answers 304 to If-Modified-Since-Version on unchanged lists (controllers/ApiController.php, tests/remote/tests/3/version.test.js)", async () => {
    const { get } = openApi();
    const unchanged = await get(`/groups/${GROUP.id}/settings?since=12`, {
      "If-Modified-Since-Version": "12",
    });
    expect(unchanged.response.status).toBe(304);
    expect(unchanged.response.headers.get("Last-Modified-Version")).toBeNull();
    expect(unchanged.body).toBeNull();
    for (const target of ["items", "items/top", "items/trash", "collections", "searches"]) {
      expect((await get(`/groups/${GROUP.id}/${target}`, { "If-Modified-Since-Version": "13" })).response.status).toBe(304);
    }
    expect((await get(`/groups/${GROUP.id}/deleted?since=12`, { "If-Modified-Since-Version": "12" })).response.status).toBe(200);
    const changed = await get(`/groups/${GROUP.id}/settings?since=11`, {
      "If-Modified-Since-Version": "11",
    });
    expect(changed.response.status).toBe(200);
  });

  it("pages with limit and Link (model/API.inc.php, tests/remote/tests/3/params.test.js); Fixture accepts synthetic keys", async () => {
    const { get, api } = openApi();
    for (let index = 0; index < 60; index++) {
      api.user.putItem({ key: `PAGE${String(index).padStart(4, "0")}`, itemType: "book" });
    }
    const first = await get("/users/1000001/items");
    expect((first.body as unknown[]).length).toBe(25);
    expect(first.response.headers.get("Total-Results")).toBe("60");
    expect(first.response.headers.get("Link")).toBe(
      [
        `<${BASE}/users/1000001/items?start=25>; rel="next"`,
        `<${BASE}/users/1000001/items?start=50>; rel="last"`,
        `<https://www.zotero.org/users/1000001/items>; rel="alternate"`,
      ].join(", "),
    );
    expect((await get("/users/1000001/items?limit=10&start=20")).response.headers.get("Link")).toBe(
      [
        `<${BASE}/users/1000001/items?limit=10>; rel="first"`,
        `<${BASE}/users/1000001/items?limit=10&start=10>; rel="prev"`,
        `<${BASE}/users/1000001/items?limit=10&start=30>; rel="next"`,
        `<${BASE}/users/1000001/items?limit=10&start=50>; rel="last"`,
        `<https://www.zotero.org/users/1000001/items>; rel="alternate"`,
      ].join(", "),
    );
    expect((await get("/users/1000001/items?limit=10&start=50")).response.headers.get("Link")).toBe(
      [
        `<${BASE}/users/1000001/items?limit=10>; rel="first"`,
        `<${BASE}/users/1000001/items?limit=10&start=40>; rel="prev"`,
        `<https://www.zotero.org/users/1000001/items>; rel="alternate"`,
      ].join(", "),
    );
    const empty = await get("/users/1000001/items?itemKey=&limit=50");
    expect((empty.body as unknown[]).length).toBe(50);
    expect(empty.response.headers.get("Total-Results")).toBe("60");
    const keys = Array.from({ length: 30 }, (_, index) => `PAGE${String(index).padStart(4, "0")}`);
    const capped = await get(`/users/1000001/items?itemKey=${keys.join(",")}`);
    expect((capped.body as unknown[]).length).toBe(30);
    expect(capped.response.headers.get("Total-Results")).toBe("30");
    const limited = await get(`/users/1000001/items?itemKey=${keys.join(",")}&limit=30`);
    expect((limited.body as unknown[]).length).toBe(30);
  });

  it("answers at most 100 objects to a request with object keys (MAX_OBJECT_KEYS and the itemKey case of model/API.inc.php)", async () => {
    const { get, api } = openApi();
    const keys = Array.from({ length: 101 }, (_, index) => `KEYS${String(index).padStart(4, "0")}`);
    for (const key of keys) api.user.putItem({ key, itemType: "book" });
    const full = await get(`/users/1000001/items?itemKey=${keys.slice(0, 100).join(",")}`);
    expect((full.body as unknown[]).length).toBe(100);
    expect(full.response.headers.get("Total-Results")).toBe("100");
    const capped = await get(`/users/1000001/items?itemKey=${keys.join(",")}&limit=101`);
    expect((capped.body as unknown[]).length).toBe(100);
    expect(capped.response.headers.get("Total-Results")).toBe("101");
  });

  it("refuses an invalid or revoked key and private library outside the grant; Fixture refuses writes by design (controllers/KeysController.php, tests/remote/tests/3/keys.test.js, model/Permissions.inc.php)", async () => {
    const { api, get, key } = openApi();
    const wrong = await api.handle(
      new Request(`${BASE}/keys/current`, {
        headers: { "Zotero-API-Version": "3", "Zotero-API-Key": newApiKey() },
      }),
    );
    expect(wrong.status).toBe(403);
    expect(api.requests.at(-1)).toMatchObject({ key: "invalid", status: 403 });
    const current = await get("/keys/current");
    expect(current.body).toEqual({ key, userID: 1000001, username: "group-member", displayName: "", access: { user: { library: true }, groups: { all: { library: true, write: false } } } });
    const absent = await api.handle(new Request(`${BASE}/keys/current`, { headers: { "Zotero-API-Version": "3" } }));
    expect(absent.status).toBe(403);
    const privateGroup = { ...GROUP, id: GROUP.id + 1, data: { ...GROUP.data, id: GROUP.id + 1, type: "Private", libraryReading: "members" } };
    api.addGroup(privateGroup);
    const reader = newApiKey();
    api.addKey(reader, { user: { library: true }, groups: {} });
    const outside = await api.handle(
      new Request(`${BASE}/groups/${privateGroup.id}/items`, {
        headers: { "Zotero-API-Version": "3", "Zotero-API-Key": reader },
      }),
    );
    expect(outside.status).toBe(403);
    expect((await get(`/groups/${privateGroup.id}`, { "Zotero-API-Key": reader })).response.status).toBe(404);
    expect((await get(`/groups/${GROUP.id}/items`, { "Zotero-API-Key": reader })).response.status).toBe(200);

    const write = await api.handle(
      new Request(`${BASE}/users/1000001/items`, {
        method: "POST",
        headers: { "Zotero-API-Version": "3", "Zotero-API-Key": reader },
        body: "[]",
      }),
    );
    expect(write.status).toBe(403);
    api.revokeKey(reader);
    expect((await get("/keys/current", { "Zotero-API-Key": reader })).response.status).toBe(403);
  });

  it("filters personal notes by key grant and allows group notes (tests/remote/tests/3/permissions.test.js)", async () => {
    const { api, key, get } = openApi();
    api.user.putItem({ key: "BOOK0001", itemType: "book", title: "A book" });
    api.user.putItem({ key: "NOTE0001", itemType: "note", note: "<p>A note</p>", parentItem: "BOOK0001" });
    const group = api.groups.get(GROUP.id)!;
    group.putItem({ key: "NOTE0002", itemType: "note", note: "<p>A group note</p>" });
    const listed = async () => ({
      versions: Object.keys((await get("/users/1000001/items?format=versions")).body as object).sort(),
      keyed: ((await get("/users/1000001/items?itemKey=BOOK0001,NOTE0001")).body as WebApiItem[]).map((item) => item.key),
      group: Object.keys((await get(`/groups/${GROUP.id}/items?format=versions`)).body as object),
    });

    expect(await listed()).toEqual({
      versions: ["BOOK0001"],
      keyed: ["BOOK0001"],
      group: arrayContaining(["NOTE0002"]),
    });
    api.addKey(key, { user: { library: true, notes: true }, groups: { all: { library: true, write: false } } });
    expect(await listed()).toMatchObject({ versions: ["BOOK0001", "NOTE0001"], keyed: ["BOOK0001", "NOTE0001"] });
  });

  it("lists accessible group metadata as versions with Total-Results (controllers/GroupsController.php, model/Groups.inc.php, tests/remote/tests/3/permissions.test.js)", async () => {
    const { api, get, key } = openApi();
    const id = GROUP.id + 1;
    api.addGroup({ ...GROUP, id, data: { ...GROUP.data, id, type: "Private", libraryReading: "members" } });
    api.addKey(key, { user: { library: true }, groups: {} });
    const groups = await get("/users/1000001/groups?format=versions");
    expect(groups.body).toEqual({ [String(GROUP.id)]: GROUP.version });
    expect(groups.response.headers.get("Total-Results")).toBe("1");
    expect(groups.response.headers.get("Last-Modified-Version")).toBeNull();
    api.addKey(key, { user: { library: false }, groups: { [String(id)]: { library: true } } });
    const granted = await get("/users/1000001/groups?format=versions");
    expect(granted.body).toEqual({ [GROUP.id]: GROUP.version, [id]: GROUP.version });
    expect(granted.response.headers.get("Total-Results")).toBe("2");
    expect((await get(`/groups/${id}/items`)).response.status).toBe(200);
    expect((await get("/users/1000001/items")).response.status).toBe(403);
    const group = await get(`/groups/${id}`);
    expect(group.response.headers.get("Last-Modified-Version")).toBe(String(GROUP.version));
    api.addKey(key, { groups: { all: { library: true } } });
    expect((await get("/users/1000001/groups?format=versions")).body).toEqual(granted.body);
    const page = await get("/users/1000001/groups?limit=1");
    expect(page.body).toEqual([GROUP]);
    expect(page.response.headers.get("Total-Results")).toBe("2");
    expect(page.response.headers.get("Link")).toContain('rel="next"');
    const anonymous = await api.handle(new Request(`${BASE}/users/1000001/groups?format=versions`, { headers: { "Zotero-API-Version": "3" } }));
    expect(anonymous.status).toBe(200);
    expect(await anonymous.json()).toEqual(groups.body);
  });

  it("filters collection keys and answers at most 100 collections, as for items (MAX_OBJECT_KEYS of model/API.inc.php, model/Collections.inc.php)", async () => {
    const { api, get } = openApi();
    const keys = Array.from({ length: 101 }, (_, index) => `COLL${String(index).padStart(4, "0")}`);
    for (const key of keys) api.user.putCollection({ key, name: key, parentCollection: false, relations: {} });
    const selected = await get(`/users/1000001/collections?collectionKey=${keys.slice(0, 100).join(",")}`);
    expect((selected.body as WebApiCollection[]).length).toBe(100);
    expect(selected.response.headers.get("Total-Results")).toBe("100");
    const capped = await get(`/users/1000001/collections?collectionKey=${keys.join(",")}`);
    expect((capped.body as WebApiCollection[]).length).toBe(100);
    expect(capped.response.headers.get("Total-Results")).toBe("101");
  });

  it("pages explicit version limits and reports filtered totals (model/API.inc.php, tests/remote/tests/3/params.test.js)", async () => {
    const { get, api } = openApi();
    for (const key of ["TESTAAA1", "TESTAAA2", "TESTAAA3"]) api.user.putItem({ key, itemType: "book" });
    const first = await get("/users/1000001/items?format=versions&limit=1&start=1");
    expect(first.body).toEqual({ TESTAAA2: 2 });
    expect(first.response.headers.get("Total-Results")).toBe("3");
    expect(first.response.headers.get("Link")).toContain('start=2>; rel="next"');
    expect((await get("/users/1000001/items?format=versions")).body).toEqual({ TESTAAA1: 1, TESTAAA2: 2, TESTAAA3: 3 });
  });

  it("filters settings by since and reports empty saved searches because their contents are outside the Fixture surface (controllers/SettingsController.php, controllers/SearchesController.php, tests/remote/tests/3/settings.test.js)", async () => {
    const { get, api } = openApi();
    api.user.putSetting("tagColors", []);
    api.user.putSetting("lastRead_TESTAAA1", 123);
    const settings = await get("/users/1000001/settings?since=1");
    expect(settings.body).toEqual({ lastRead_TESTAAA1: { value: 123, version: 2 } });
    expect(settings.response.headers.get("Last-Modified-Version")).toBe("2");
    api.user.deleteSetting("tagColors");
    expect((await get("/users/1000001/deleted?since=2")).body).toMatchObject({ settings: ["tagColors"] });
    for (const [query, body] of [["?format=versions", {}], ["", []]] as const) {
      const searches = await get(`/users/1000001/searches${query}`);
      expect(searches.body).toEqual(body);
      expect(searches.response.headers.get("Total-Results")).toBe("0");
      expect(searches.response.headers.get("Last-Modified-Version")).toBe("3");
      expect(searches.response.headers.get("Link")).toContain('rel="alternate"');
    }
  });

  it("answers the anonymous HEAD schema probe with configurable version headers; the Fixture omits mapping content (include/config/routes.inc.php, controllers/MappingsController.php, controllers/ApiController.php)", async () => {
    const { api } = openApi();
    api.schemaVersion = 99;
    const response = await api.handle(new Request(`${BASE}/itemTypes`, { method: "HEAD" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("Zotero-API-Version")).toBe("3");
    expect(response.headers.get("Zotero-Schema-Version")).toBe("99");
    expect(await response.text()).toBe("");
  });

  it("rejects start beyond 50000 outside the Zotero web library (controllers/ApiController.php, tests/remote/tests/3/limits.test.js)", async () => {
    const { get } = openApi();
    expect((await get("/users/1000001/items/top?start=50000")).response.status).toBe(200);
    expect((await get("/users/1000001/items/top?start=50001&since=1")).response.status).toBe(400);
    expect((await get("/users/1000001/collections?start=50001")).response.status).toBe(400);
    expect((await get("/users/1000001/items/top?start=50001", { Origin: "https://www.zotero.org" })).response.status).toBe(200);
  });

  it("pages every key in one answer whatever limit says (model/API.inc.php MAX_OBJECT_KEYS)", async () => {
    const { api, get } = openApi();
    const keys = Array.from({ length: 30 }, (_, index) => `KEYD${String(index).padStart(4, "0")}`);
    for (const key of keys) {
      api.user.putItem({ key, itemType: "book" });
      api.user.putCollection({ key, name: key, parentCollection: false, relations: {} });
    }
    for (const [target, param] of [["items", "itemKey"], ["collections", "collectionKey"]] as const) {
      for (const format of ["json", "versions"]) {
        const answer = await get(`/users/1000001/${target}?${param}=${keys.join(",")}&limit=10&format=${format}`);
        expect(Object.keys(answer.body as object)).toHaveLength(30);
        expect(answer.response.headers.get("Total-Results")).toBe("30");
        expect(answer.response.headers.get("Link")).not.toContain('rel="next"');
      }
    }
  });

  it("compares the parent version with since for a child key under items/top (model/Items.inc.php)", async () => {
    const { get } = openApi();
    const top = (since: number) =>
      get(`/groups/${GROUP.id}/items/top?format=versions&itemKey=QK48VF5T&since=${since}`);
    expect((await top(10)).body).toEqual({ KC6WFG78: 12 });
    expect((await top(11)).body).toEqual({ KC6WFG78: 12 });
    expect((await top(12)).body).toEqual({});
  });

  it.each([" ", "0x1A", "1e", "abc"])("refuses since=%j that PHP is_numeric rejects (model/API.inc.php, controllers/DeletedController.php)", async (since) => {
    const { get } = openApi();
    for (const path of ["deleted", "items", "collections", "settings"]) {
      expect((await get(`/users/1000001/${path}?since=${encodeURIComponent(since)}`)).response.status).toBe(400);
    }
  });

  it("drops a parameter with an empty value before it reads the parameters (model/URL.inc.php proper_parse_str, controllers/DeletedController.php)", async () => {
    const { get } = openApi();
    expect((await get("/users/1000001/deleted?since=")).response.status).toBe(400);
    for (const path of ["items", "collections", "settings"]) {
      expect((await get(`/users/1000001/${path}?since=`)).response.status).toBe(200);
    }
    expect((await get("/users/1000001/groups?format=")).response.status).toBe(200);
    expect((await get(`/groups/${GROUP.id}/items?itemKey=&limit=1&includeTrashed=1`)).body).toHaveLength(1);
  });

  it.each(["0", "12", " 12", "1.5", "1e1", ".5", "-1"])("accepts since=%j that PHP is_numeric accepts (model/API.inc.php)", async (since) => {
    const { get } = openApi();
    expect((await get(`/users/1000001/deleted?since=${encodeURIComponent(since)}`)).response.status).toBe(200);
  });

  it("answers 403 for the library of another served account and 404 for an unknown user (controllers/ApiController.php, controllers/ItemsController.php, controllers/CollectionsController.php, controllers/SettingsController.php, controllers/SearchesController.php, controllers/DeletedController.php)", async () => {
    const { api, get } = openApi();
    api.neighbours.add(new FakeZoteroApi({ userID: 1000002, username: "second" }));
    for (const target of ["items", "items/top", "collections", "searches", "settings", "deleted?since=0"]) {
      expect((await get(`/users/1000002/${target}`)).response.status).toBe(403);
      expect((await get(`/users/1000009/${target}`)).response.status).toBe(404);
    }
  });

  it("lists the groups that the key can view for a key of another account (controllers/GroupsController.php, model/Groups.inc.php, model/Permissions.inc.php)", async () => {
    const { api, get } = openApi();
    const id = GROUP.id + 1;
    api.addGroup({ ...GROUP, id, data: { ...GROUP.data, id, type: "Private", libraryReading: "members" } });
    const foreign = newApiKey();
    api.addKey(foreign, { user: { library: true }, groups: { all: { library: true } } }, { userID: 1000002, username: "second" });
    const asForeign = { "Zotero-API-Key": foreign };
    const listed = await get("/users/1000001/groups?format=versions", asForeign);
    expect(listed.response.status).toBe(200);
    expect(listed.body).toEqual({ [String(GROUP.id)]: GROUP.version });
    expect(listed.response.headers.get("Total-Results")).toBe("1");
    expect((await get(`/groups/${id}/items`, asForeign)).response.status).toBe(403);
    api.addKey(foreign, { groups: { [String(id)]: { library: true } } }, { userID: 1000002, username: "second" });
    const granted = await get("/users/1000001/groups?format=versions", asForeign);
    expect(Object.keys(granted.body as object).sort()).toEqual([String(GROUP.id), String(id)].sort());
    expect((await get(`/groups/${id}/items`, asForeign)).response.status).toBe(200);
  });

  it("refuses an unknown group list format and the start offsets of the group list (controllers/GroupsController.php, model/API.inc.php isValidFormatForAction, controllers/ApiController.php checkStartOffset)", async () => {
    const { get } = openApi();
    expect((await get("/users/1000001/groups?format=bogus")).response.status).toBe(400);
    for (const format of ["json", "versions"]) {
      expect((await get(`/users/1000001/groups?format=${format}`)).response.status).toBe(200);
    }
    expect((await get("/users/1000001/groups?start=1000")).response.status).toBe(200);
    const unavailable = await get("/users/1000001/groups?start=1001");
    expect(unavailable.response.status).toBe(503);
    expect(unavailable.body).toBe("Service unavailable");
    expect((await get("/users/1000001/groups?start=50000")).response.status).toBe(503);
    expect((await get("/users/1000001/groups?start=50001")).response.status).toBe(400);
    expect((await get("/users/1000001/groups?start=50001", { Origin: "https://www.zotero.org" })).response.status).toBe(503);
  });

  it("reads a public group of another served account with the key of the second account, and lists it (controllers/GroupsController.php, model/Permissions.inc.php, model/Groups.inc.php)", async () => {
    const { api } = openApi();
    const second = new FakeZoteroApi({ userID: 1000002, username: "second" });
    const secondKey = newApiKey();
    second.addKey(secondKey, { user: { library: true }, groups: { all: { library: true } } });
    const id = GROUP.id + 1;
    api.addGroup({ ...GROUP, id, data: { ...GROUP.data, id, type: "Private", libraryReading: "members" } });
    await using server = await startFakeZoteroServer(api, { additionalApis: [second] });
    const get = (path: string) =>
      fetch(`${server.url}${path}`, { headers: { "Zotero-API-Version": "3", "Zotero-API-Key": secondKey } });
    const group = await get(`/groups/${GROUP.id}`);
    expect(group.status).toBe(200);
    expect(await group.json()).toEqual(GROUP);
    const items = await get(`/groups/${GROUP.id}/items?format=versions&includeTrashed=1`);
    expect(items.status).toBe(200);
    expect(await items.json()).toEqual({ KC6WFG78: 12, QK48VF5T: 9 });
    expect((await get("/users/1000001/groups?format=versions")).status).toBe(200);
    expect((await get(`/groups/${id}`)).status).toBe(404);
    expect((await get(`/groups/${id}/items`)).status).toBe(403);
  });

  it("answers 304, then invalid parameters, then the start limit, then 403, in the order of ApiController::init (controllers/ApiController.php checkLibraryIfModifiedSinceVersion, checkStartOffset)", async () => {
    const { api, get } = openApi();
    const blind = newApiKey();
    api.addKey(blind, { user: { library: false }, groups: {} });
    const asBlind = { "Zotero-API-Key": blind };
    const unchanged = { "If-Modified-Since-Version": "99" };
    expect((await get("/users/1000001/items")).response.status).toBe(200);
    expect((await get("/users/1000001/items", asBlind)).response.status).toBe(403);
    expect((await get("/users/1000001/items?start=50001", asBlind)).response.status).toBe(400);
    expect((await get("/users/1000001/items?since=abc", asBlind)).response.status).toBe(400);
    expect((await get("/users/1000001/items?start=50001&since=abc", unchanged)).response.status).toBe(304);
    expect((await get("/users/1000001/items?start=50001", { ...asBlind, ...unchanged })).response.status).toBe(400);
    expect((await get(`/groups/${GROUP.id}/items?start=50001&since=abc`, unchanged)).response.status).toBe(304);
  });

  it("refuses an unknown items format and an invalid since on the group routes (model/API.inc.php isValidFormatForAction, controllers/GroupsController.php)", async () => {
    const { get } = openApi();
    for (const format of ["bogus", "atomic"]) {
      expect((await get(`/users/1000001/items?format=${format}`)).response.status).toBe(400);
      expect((await get(`/users/1000001/items/top?format=${format}`)).response.status).toBe(400);
    }
    for (const format of ["json", "versions", "keys", "bib", "atom", "ris", "csljson", "globalKeys"]) {
      expect((await get(`/users/1000001/items?format=${format}`)).response.status).toBe(200);
    }
    expect((await get("/users/1000001/collections?format=bogus")).response.status).toBe(200);
    for (const path of ["/users/1000001/groups", `/groups/${GROUP.id}`]) {
      expect((await get(`${path}?since=abc`)).response.status).toBe(400);
      expect((await get(`${path}?since=3`)).response.status).toBe(200);
    }
    expect((await get(`/groups/${GROUP.id}?format=bogus`)).response.status).toBe(400);
  });

  it("applies no key filter when itemKey or collectionKey holds no key after empty entries are dropped (model/API.inc.php, model/Items.inc.php)", async () => {
    const { get } = openApi();
    const all = await get(`/groups/${GROUP.id}/items?itemKey=,&includeTrashed=1&limit=1`);
    expect((all.body as unknown[]).length).toBe(2);
    expect(all.response.headers.get("Total-Results")).toBe("2");
    expect((await get(`/groups/${GROUP.id}/items/top?format=versions&itemKey=,`)).body).toEqual({ KC6WFG78: 12 });
    const collections = await get(`/groups/${GROUP.id}/collections?collectionKey=,,`);
    expect((collections.body as unknown[]).length).toBe(COLLECTIONS.length);
    expect((await get(`/groups/${GROUP.id}/items?itemKey=,KC6WFG78,&includeTrashed=1`)).response.headers.get("Total-Results")).toBe("1");
  });

  it("exempts HEAD from the start offset limit of ApiController::checkStartOffset (controllers/ApiController.php)", async () => {
    const { api, key } = openApi();
    const head = async (path: string) =>
      (await api.handle(new Request(`${BASE}${path}`, { method: "HEAD", headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key } }))).status;
    expect(await head("/users/1000001/items?start=50001")).toBe(200);
    expect(await head("/users/1000001/collections?start=50001")).toBe(200);
    expect(await head("/users/1000001/groups?start=50001")).toBe(503);
    expect(await head("/users/1000001/groups?start=1000")).toBe(200);
  });

  it("drops a key from the deletion log when an object with that key is saved again (model/Item.inc.php, model/Collection.inc.php, model/Setting.inc.php)", async () => {
    const { api, get } = openApi();
    const { user } = api;
    user.putItem({ key: "AGAIN001", itemType: "book" });
    user.putCollection({ key: "AGAIN002", name: "Again", parentCollection: false, relations: {} });
    user.putSetting("lastRead_AGAIN001", 1);
    const deleted = async (since: number) =>
      (await get(`/users/1000001/deleted?since=${since}`)).body as Record<string, string[]>;
    user.deleteItem("AGAIN001");
    user.deleteCollection("AGAIN002");
    user.deleteSetting("lastRead_AGAIN001");
    expect(await deleted(0)).toMatchObject({ items: ["AGAIN001"], collections: ["AGAIN002"], settings: ["lastRead_AGAIN001"] });
    user.putItem({ key: "AGAIN001", itemType: "book" });
    user.putCollection({ key: "AGAIN002", name: "Again", parentCollection: false, relations: {} });
    user.putSetting("lastRead_AGAIN001", 2);
    expect(await deleted(0)).toMatchObject({ items: [], collections: [], settings: [] });
    expect((await get("/users/1000001/items?format=versions&since=6")).body).toEqual({ AGAIN001: 7 });
    user.deleteItem("AGAIN001");
    expect(await deleted(7)).toMatchObject({ items: ["AGAIN001"] });
    expect(await deleted(10)).toMatchObject({ items: [] });
  });

  it.each([
    "app://obsidian.md",
    "capacitor://localhost",
  ])("sends CORS headers to %s (dataserver controllers/ApiController.php at f1df956a7abf48fd6447ad3814a5249b8376afe7)", async (origin) => {
    const { api, key } = openApi();
    await using server = await startFakeZoteroServer(api);
    const headers = { Origin: origin, "Zotero-API-Version": "3", "Zotero-API-Key": key };
    const get = (path: string, extra: Record<string, string> = {}) =>
      fetch(`${server.url}${path}`, { headers: { ...headers, ...extra } });
    const answers = [
      await get("/users/1000001/items?limit=1"),
      await get(`/groups/${GROUP.id}/settings`, { "If-Modified-Since-Version": "12" }),
      await get("/keys/current", { "Zotero-API-Key": newApiKey() }),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([200, 304, 403]);
    for (const answer of answers) {
      expect(answer.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(answer.headers.get("Access-Control-Expose-Headers")).toBe(
        "Backoff, ETag, Last-Modified-Version, Link, Retry-After, Total-Results, Zotero-API-Version, Zotero-Full-Text-Reindexing, Zotero-TTS-Standard-Credits-Remaining, Zotero-TTS-Premium-Credits-Remaining, Zotero-TTS-Dev",
      );
    }
    const preflight = await fetch(`${server.url}/users/1000001/items?limit=1`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers":
          "zotero-api-key,zotero-api-version,if-modified-since-version,zotero-schema-version",
      },
    });
    expect(preflight.status).toBe(200);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(preflight.headers.get("Access-Control-Allow-Headers")?.toLowerCase().split(", ")).toEqual(
      expect.arrayContaining(["zotero-api-key", "zotero-api-version", "if-modified-since-version", "zotero-schema-version"]),
    );
    expect(preflight.headers.get("Access-Control-Allow-Methods")).toContain("GET");
  });

  it("records each request that fakeRequestUrl sends, whatever its method, before it answers, and reads the body of a write", async () => {
    const { api, key } = openApi();
    const send = fakeRequestUrl(api);
    const methods = ["HEAD", "POST", "PROPFIND", "GET"];
    for (const method of methods)
      await send({
        url: `${BASE}/users/1000001/items`,
        method,
        headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key },
      });
    expect(api.requests.map((request) => request.method)).toEqual(methods);
    api.addKey(key, { user: { library: true, write: true } });
    const written = await send({
      url: `${BASE}/users/1000001/items`,
      method: "POST",
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key },
      body: new TextEncoder().encode("[{}]").buffer,
    });
    expect(new TextDecoder().decode(written.arrayBuffer)).toContain('"failed":{"0"');
  });

  it("omits CORS headers from a request without an Origin", async () => {
    const { api, key } = openApi();
    await using server = await startFakeZoteroServer(api);
    const response = await fetch(`${server.url}/keys/current`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("serves two accounts on one port with the key of each request and refuses the library of the other (controllers/ApiController.php, controllers/ItemsController.php)", async () => {
    const { api, key } = openApi();
    const second = new FakeZoteroApi({ userID: 1000002, username: "second" });
    const secondKey = newApiKey();
    second.addKey(secondKey, { user: { library: true } });
    second.user.putItem({ key: "BOOK0002", itemType: "book" });
    second.user.putItem({ key: "BOOK0003", itemType: "book" });
    await using server = await startFakeZoteroServer(api, { additionalApis: [second] });
    const get = (path: string, credential: Record<string, string>) =>
      fetch(`${server.url}${path}`, { headers: { "Zotero-API-Version": "3", ...credential } });
    expect(await (await get("/keys/current", { "Zotero-API-Key": key })).json()).toMatchObject({ userID: 1000001 });
    expect(await (await get("/keys/current", { Authorization: `Bearer ${secondKey}` })).json()).toMatchObject({ userID: 1000002 });
    const items = await get("/users/1000002/items?limit=1", { "Zotero-API-Key": secondKey });
    expect(await items.json()).toEqual([expect.objectContaining({ key: "BOOK0002" })]);
    expect(items.headers.get("Link")).toContain(`<${server.url}/users/1000002/items?limit=1&start=1>; rel="next"`);
    expect((await get("/users/1000001/items", { "Zotero-API-Key": secondKey })).status).toBe(403);
    expect((await get("/users/1000009/items", { "Zotero-API-Key": secondKey })).status).toBe(404);
    const id = GROUP.id + 1;
    api.addGroup({ ...GROUP, id, data: { ...GROUP.data, id, type: "Private", libraryReading: "members" } });
    const listed = await get("/users/1000001/groups?format=versions", { "Zotero-API-Key": secondKey });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ [String(GROUP.id)]: GROUP.version });
    expect((await get("/users/1000009/groups", { "Zotero-API-Key": secondKey })).status).toBe(404);
    second.revokeKey(secondKey);
    expect((await get("/keys/current", { "Zotero-API-Key": secondKey })).status).toBe(403);
  });

  it("reserves control paths before dispatching requests to the served API", async () => {
    const { api, key } = openApi();
    await using server = await startFakeZoteroServer(api);
    const headers = { "Zotero-API-Version": "3", "Zotero-API-Key": key };
    for (const path of ["/__fixture", "/__fixture/", "/__fixture/unknown?case=1"]) {
      for (const method of ["GET", "OPTIONS", "POST"]) {
        const response = await fetch(`${server.url}${path}`, { method, headers });
        expect(response.status).toBe(404);
      }
    }
    expect(api.requests).toEqual([]);
    const response = await fetch(`${server.url}/keys/current`, { headers });
    expect(response.status).toBe(200);
  });

  it("serves library changes alongside custom control routes on the current data set without measuring control traffic", async () => {
    const { api, key } = openApi();
    let current = api;
    await using server = await startFakeZoteroServer(() => current, {
      control: (url) => {
        if (url.pathname !== "/__fixture/ctl/reset")
          return new Response(null, { status: 404 });
        current = new FakeZoteroApi({ userID: api.userID, username: "replacement" });
        current.addKey(key, { user: { library: true } });
        return Response.json({ ok: true });
      },
    });
    const control = (path: string, init?: RequestInit) =>
      fetch(`${server.url}/__fixture/${path}`, init);
    expect(await (await control("ctl/reset")).json()).toEqual({ ok: true });
    const origin = "capacitor://localhost";
    const preflight = await control("library-change", {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
    });
    expect(preflight.status).toBe(404);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const change = await control("library-change", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        library: { type: "user", id: api.userID },
        operation: "add-item",
        key: "BKAA2222",
        fields: { itemType: "book" },
      }),
    });
    expect(change.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(await change.json()).toEqual({ version: 1 });
    expect(await (await control("library-state")).json()).toMatchObject([
      { name: "replacement", version: 1, items: [{ key: "BKAA2222" }] },
    ]);
    expect(api.user.items.size).toBe(0);
    expect(server.requests()).toBe(0);
    expect(server.bytes()).toBe(0);
    const response = await fetch(`${server.url}/users/${api.userID}/items`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject([{ key: "BKAA2222" }]);
    expect(server.requests()).toBe(1);
    expect(server.bytes()).toBeGreaterThan(0);
  });
});

it(`serves each library change once through since and deleted (${DATASERVER}, tests/remote/tests/3/version.test.js, controllers/DeletedController.php, model/Items.inc.php, model/Collections.inc.php)`, async () => {
  const { api, key } = openApi();
  api.addKey(key, { user: { library: true, notes: true } });
  await using server = await startFakeZoteroServer(api);
  const library = { type: "user", id: api.userID };
  const base = `/users/${library.id}`;
  const get = async (path: string) => {
    const response = await fetch(`${server.url}${base}/${path}`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key },
    });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    return {
      version: Number(response.headers.get("Last-Modified-Version")),
      body,
    };
  };
  let version = 0;
  const change = async (
    operation: string,
    { key: objectKey, ...fields }: { key: string; [field: string]: unknown },
    expected: {
      items?: string[];
      collections?: string[];
      deletedItems?: string[];
      deletedCollections?: string[];
    },
  ) => {
    const response = await fetch(`${server.url}/__fixture/library-change`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ library, operation, key: objectKey, fields }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: version + 1 });
    const versions = (keys: string[] = []) =>
      Object.fromEntries(keys.map((key) => [key, version + 1]));
    expect(
      await get(`items?format=versions&includeTrashed=1&since=${version}`),
    ).toEqual({ version: version + 1, body: versions(expected.items) });
    expect(await get(`collections?format=versions&since=${version}`)).toEqual({
      version: version + 1,
      body: versions(expected.collections),
    });
    expect(await get(`deleted?since=${version}`)).toEqual({
      version: version + 1,
      body: {
        items: expected.deletedItems ?? [],
        collections: expected.deletedCollections ?? [],
        searches: [],
        tags: [],
        settings: [],
      },
    });
    version++;
  };
  await change(
    "add-item",
    { key: "PARENT22", itemType: "book", title: "Original" },
    { items: ["PARENT22"] },
  );
  await change(
    "edit-item",
    {
      key: "PARENT22",
      title: "Edited",
      tags: [{ tag: "reading" }],
      creators: [{ creatorType: "author", name: "Research Group" }],
    },
    { items: ["PARENT22"] },
  );
  expect((await get("items?itemKey=PARENT22")).body).toMatchObject([
    {
      data: {
        title: "Edited",
        dateAdded: "2026-01-05T10:00:00Z",
        dateModified: "2026-01-05T10:00:00Z",
        tags: [{ tag: "reading" }],
        creators: [{ creatorType: "author", name: "Research Group" }],
      },
    },
  ]);
  await change("trash-item", { key: "PARENT22" }, { items: ["PARENT22"] });
  expect((await get("items/trash?format=versions")).body).toEqual({
    PARENT22: version,
  });
  expect((await get("items?format=versions")).body).toEqual({});
  await change("restore-item", { key: "PARENT22" }, { items: ["PARENT22"] });
  expect((await get("items/trash?format=versions")).body).toEqual({});
  await change(
    "add-item",
    {
      key: "NTEA2222",
      itemType: "note",
      parentItem: "PARENT22",
      note: "Original note",
    },
    { items: ["NTEA2222"] },
  );
  await change(
    "edit-item",
    { key: "NTEA2222", note: "Edited note" },
    { items: ["NTEA2222"] },
  );
  expect((await get("items?itemKey=NTEA2222")).body).toMatchObject([
    { data: { itemType: "note", parentItem: "PARENT22", note: "Edited note" } },
  ]);
  await change(
    "delete-item",
    { key: "NTEA2222" },
    { deletedItems: ["NTEA2222"] },
  );
  await change(
    "add-item",
    { key: "ATTACH22", itemType: "attachment", parentItem: "PARENT22" },
    { items: ["ATTACH22"] },
  );
  await change(
    "add-item",
    {
      key: "ANNAT222",
      itemType: "annotation",
      parentItem: "ATTACH22",
      annotationType: "highlight",
      annotationComment: "Original",
    },
    { items: ["ANNAT222"] },
  );
  await change(
    "edit-item",
    { key: "ANNAT222", annotationComment: "Edited" },
    { items: ["ANNAT222"] },
  );
  expect((await get("items?itemKey=ANNAT222")).body).toMatchObject([
    {
      data: {
        itemType: "annotation",
        parentItem: "ATTACH22",
        annotationComment: "Edited",
      },
    },
  ]);
  await change(
    "delete-item",
    { key: "ANNAT222" },
    { deletedItems: ["ANNAT222"] },
  );
  await change(
    "add-item",
    {
      key: "ANNAT223",
      itemType: "annotation",
      parentItem: "ATTACH22",
      annotationType: "highlight",
    },
    { items: ["ANNAT223"] },
  );
  await change(
    "add-collection",
    { key: "CLLECT22", name: "Reading", parentCollection: false },
    { collections: ["CLLECT22"] },
  );
  await change(
    "edit-collection",
    { key: "CLLECT22", name: "Read" },
    { collections: ["CLLECT22"] },
  );
  expect((await get("collections?collectionKey=CLLECT22")).body).toMatchObject([
    { data: { name: "Read", parentCollection: false } },
  ]);
  await change(
    "edit-item",
    { key: "PARENT22", collections: ["CLLECT22"] },
    { items: ["PARENT22"] },
  );
  await change(
    "delete-collection",
    { key: "CLLECT22" },
    { deletedCollections: ["CLLECT22"], items: ["PARENT22"] },
  );
  await change(
    "add-item",
    {
      key: "NTEA2223",
      itemType: "note",
      parentItem: "PARENT22",
      note: "Child note",
    },
    { items: ["NTEA2223"] },
  );
  await change(
    "delete-item",
    { key: "PARENT22" },
    { deletedItems: ["PARENT22", "ATTACH22", "NTEA2223", "ANNAT223"] },
  );
  expect((await get("items?format=versions&includeTrashed=1")).body).toEqual(
    {},
  );
});

it("changes the selected group or account only and reports invalid changes without a write", async () => {
  const { api, key } = openApi();
  const second = new FakeZoteroApi({ userID: 1000002, username: "second" });
  const secondKey = newApiKey();
  second.addKey(secondKey, { user: { library: true } });
  await using server = await startFakeZoteroServer(api, {
    additionalApis: [second],
  });
  const change = (input: unknown) =>
    fetch(`${server.url}/__fixture/library-change`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  const get = async (path: string, credential: string) => {
    const response = await fetch(`${server.url}${path}`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": credential },
    });
    const body: unknown = await response.json();
    return {
      version: response.headers.get("Last-Modified-Version"),
      body,
    };
  };
  const group = { type: "group", id: GROUP.id };
  const collection = COLLECTIONS[0]!;
  const renamed = await change({
    library: group,
    operation: "edit-collection",
    key: collection.key,
    fields: { name: "Renamed" },
  });
  expect(await renamed.json()).toEqual({ version: 13 });
  expect(
    await get(`/groups/${group.id}/collections?format=versions&since=12`, key),
  ).toEqual({ version: "13", body: { [collection.key]: 13 } });
  const added = await change({
    library: { type: "user", id: second.userID },
    operation: "add-item",
    key: "BKAA2223",
    fields: { itemType: "book" },
  });
  expect(await added.json()).toEqual({ version: 1 });
  expect(
    await get(`/users/${second.userID}/items?format=versions`, secondKey),
  ).toEqual({ version: "1", body: { BKAA2223: 1 } });
  expect(await get(`/users/${api.userID}/items?format=versions`, key)).toEqual({
    version: "0",
    body: {},
  });
  for (const invalid of [
    { library: group, operation: "add-item", key: "INVALID1", fields: { itemType: "book" } },
    { library: group, operation: "add-collection", key: "INVALID0", fields: { name: "Invalid" } },
    { library: group, operation: "unknown", key: collection.key },
    { library: group, operation: "delete-item", key: "MISSING2" },
    {
      library: group,
      operation: "add-collection",
      key: collection.key,
      fields: { name: "Duplicate" },
    },
    {
      library: group,
      operation: "edit-collection",
      key: collection.key,
      fields: { name: 4 },
    },
    {
      library: { type: "user", id: 0 },
      operation: "trash-item",
      key: "MISSING2",
    },
  ]) {
    expect((await change(invalid)).status).toBe(400);
  }
  expect(
    await get(`/groups/${group.id}/collections?format=versions&since=13`, key),
  ).toEqual({ version: "13", body: {} });
});

describe(`on-demand Fixture pauses and keys against ${DATASERVER} and the Web API Source retry rules`, () => {
  it("adds Backoff to the next answer even on failure (controllers/ApiController.php)", async () => {
    const { api, key } = openApi();
    await using server = await startFakeZoteroServer(api);
    const control = (operation: object) => fetch(`${server.url}/__fixture/api-control`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(operation),
    });
    expect((await control({ operation: "backoff", seconds: 12 })).status).toBe(200);
    const get = (usedKey: string) => fetch(`${server.url}/keys/current`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": usedKey, Origin: "app://obsidian.md" },
    });
    const rejected = await get("invalid");
    expect(rejected.status).toBe(403);
    expect(rejected.headers.get("Backoff")).toBe("12");
    expect(rejected.headers.get("Access-Control-Expose-Headers")).toContain("Backoff");
    const accepted = await get(key);
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("Backoff")).toBeNull();
    expect((await control({ operation: "backoff", seconds: 8 })).status).toBe(200);
    expect((await control({ operation: "rate-limit", key, seconds: 7 })).status).toBe(200);
    const limited = await get(key);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Backoff")).toBe("8");
    expect(limited.headers.get("Retry-After")).toBe("7");
  });

  it("refuses the next request of one key with 429 and the next request of either account with 503 (controllers/ApiController.php; Web API Source retry rules)", async () => {
    const { api, key } = openApi();
    const other = new FakeZoteroApi({ userID: 1000002, username: "other-reader" });
    const otherKey = newApiKey();
    other.addKey(otherKey, { user: { library: true } });
    await using server = await startFakeZoteroServer(api, { additionalApis: [other] });
    const control = (operation: object) => fetch(`${server.url}/__fixture/api-control`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(operation),
    });
    const get = (usedKey: string) => fetch(`${server.url}/keys/current`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": usedKey, Origin: "app://obsidian.md" },
    });
    expect((await control({ operation: "rate-limit", key, seconds: 7 })).status).toBe(200);
    expect((await get(otherKey)).status).toBe(200);
    const limited = await get(key);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("7");
    expect(limited.headers.get("Access-Control-Expose-Headers")).toContain("Retry-After");
    expect((await get(key)).status).toBe(200);
    expect((await control({ operation: "unavailable", seconds: 9 })).status).toBe(200);
    expect((await fetch(`${server.url}/keys/current`, { method: "OPTIONS" })).status).toBe(200);
    const unavailable = await get(otherKey);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("Retry-After")).toBe("9");
    expect((await get(key)).status).toBe(200);
    expect((await get(otherKey)).status).toBe(200);
  });

  it("holds multiple answers until release without holding the controls or preflight", async () => {
    const { api, key } = openApi();
    await using server = await startFakeZoteroServer(api);
    const control = (operation: string) => fetch(`${server.url}/__fixture/api-control`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation }),
    });
    expect((await control("hold")).status).toBe(200);
    const get = () => fetch(`${server.url}/keys/current`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key },
    });
    const first = get();
    const second = get();
    try {
      await api.until((current) => current.requests.length === 2);
      expect(api.requests.map(({ status }) => status)).toEqual([null, null]);
      expect((await fetch(`${server.url}/keys/current`, { method: "OPTIONS" })).status).toBe(200);
    } finally {
      expect((await control("release")).status).toBe(200);
    }
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect((await get()).status).toBe(200);
  });

  it("rejects an invalid control without changing the active keys or next answer", async () => {
    const { api, key } = openApi();
    await using server = await startFakeZoteroServer(api);
    const control = (operation: object) => fetch(`${server.url}/__fixture/api-control`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(operation),
    });
    expect((await control({ operation: "backoff", seconds: -1 })).status).toBe(400);
    expect((await control({ operation: "rate-limit", seconds: 30, key: "unknown" })).status).toBe(400);
    expect((await control({ operation: "add-key", key, userID: api.userID })).status).toBe(400);
    expect((await control({ operation: "add-key", key: "other-key", userID: -1 })).status).toBe(400);
    const response = await fetch(`${server.url}/keys/current`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": key },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Backoff")).toBeNull();
    const current: unknown = await response.json();
    expect(current).toMatchObject({ key });
  });

  it("revokes a key and adds a key for another account (controllers/KeysController.php, tests/remote/tests/3/keys.test.js)", async () => {
    const { api, key } = openApi();
    const other = new FakeZoteroApi({ userID: 1000002, username: "other-reader" });
    const otherKey = newApiKey();
    await using server = await startFakeZoteroServer(api, { additionalApis: [other] });
    const control = (operation: object) => fetch(`${server.url}/__fixture/api-control`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(operation),
    });
    const get = (usedKey: string) => fetch(`${server.url}/keys/current`, {
      headers: { "Zotero-API-Version": "3", "Zotero-API-Key": usedKey },
    });
    expect((await control({ operation: "revoke-key", key })).status).toBe(200);
    expect((await get(key)).status).toBe(403);
    expect((await control({ operation: "add-key", key: otherKey, userID: other.userID })).status).toBe(200);
    const accepted = await get(otherKey);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ userID: other.userID, username: other.username });
    expect((await get(key)).status).toBe(403);
  });
});

it("keeps the selected active key on refresh and chooses another key only when needed", () => {
  const keys = ["first", "second"];
  expect(selectedApiKey(keys, { key: "second", sameAccount: true })).toBe("second");
  expect(selectedApiKey(keys, { key: "second", sameAccount: false })).toBe("first");
  expect(selectedApiKey(["first"], { key: "second", sameAccount: true })).toBe("first");
  expect(selectedApiKey([], { key: "second", sameAccount: true })).toBe("");
});
