import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { makeClient, StreamEvent, ZoteroWebApi } from "@zotlit/zotero-api";
import type { Group, Item, KeyDescription } from "@zotlit/zotero-api";
import publicGroup from "@zotlit/zotero-api/fixtures/web-api-public-group.json" with { type: "json" };

import type { FakeLibrary } from "./fake-zotero-api.ts";
import { FakeZoteroApi } from "./fake-zotero-api.ts";
import { startFakeZoteroServer } from "./fake-zotero-server.ts";
import { newApiKey } from "./scenario.ts";

// Each rule cites its line in zotero/dataserver@318c44227158c743b915ff8be869b59e15171ff1.

const GROUP = publicGroup.group as Group;
const PDF = "PDFA2345";
const MARK = "MARK2345";
const USER_ITEMS = "/users/1000001/items";
const GROUP_ITEMS = `/groups/${GROUP.id}/items`;
const WRITE_ALL: KeyDescription["access"] = {
  user: { library: true, write: true },
  groups: { all: { library: true, write: true } },
};

const draft = (key: string, change: Record<string, unknown> = {}) => ({
  key,
  version: 0,
  itemType: "annotation" as const,
  parentItem: PDF,
  annotationType: "highlight" as const,
  annotationText: "A quote",
  annotationComment: "",
  annotationColor: "#ffd400",
  annotationPageLabel: "1",
  annotationSortIndex: "00000|000000|00000",
  annotationPosition: '{"pageIndex":0,"rects":[[100,700,200,712]]}',
  ...change,
});

interface Report {
  readonly successful: Record<string, Item>;
  readonly success: Record<string, string>;
  readonly unchanged: Record<string, string>;
  readonly failed: Record<string, { code: number; data?: unknown }>;
}

function putPdf(library: FakeLibrary) {
  library.putItem({
    key: PDF,
    itemType: "attachment",
    linkMode: "imported_file",
    contentType: "application/pdf",
  });
}

function openApi(groupData: Record<string, unknown> = {}) {
  const api = new FakeZoteroApi({ userID: 1000001, username: "researcher" });
  const group = api.addGroup({
    ...GROUP,
    data: { ...GROUP.data, ...groupData },
  });
  putPdf(api.user);
  putPdf(group);
  const addKey = (
    access: KeyDescription["access"],
    account?: { userID: number; username: string },
  ) => {
    const key = newApiKey();
    api.addKey(key, access, account);
    return key;
  };
  const key = addKey(WRITE_ALL);
  const send = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    {
      body,
      headers,
    }: { body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const response = await api.handle(
      new Request(`https://api.zotero.org${path}`, {
        method,
        headers: {
          "Zotero-API-Version": "3",
          "Zotero-API-Key": key,
          ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    );
    const version = response.headers.get("Last-Modified-Version");
    const text = await response.text();
    return { status: response.status, version: Number(version), text };
  };
  const post = async (
    items: readonly unknown[],
    { path = USER_ITEMS, as = key }: { path?: string; as?: string } = {},
  ) => {
    const answer = await send("POST", path, {
      body: items,
      headers: { "Zotero-API-Key": as },
    });
    expect(answer).toMatchObject({ status: 200 });
    return { ...(JSON.parse(answer.text) as Report), version: answer.version };
  };
  const remove = (version: number, path = USER_ITEMS, as = key) =>
    send("DELETE", `${path}/${MARK}`, {
      headers: {
        "If-Unmodified-Since-Version": String(version),
        "Zotero-API-Key": as,
      },
    });
  return { api, key, group, addKey, send, post, remove };
}

describe("a write of annotations", () => {
  it("gives each saved object its own version and keeps the fields that a change does not name (model/DataObjects.inc.php:326, 353, 364)", async () => {
    const { api, post } = openApi();
    const created = await post([draft(MARK), draft("MARK2346")]);
    expect(created).toMatchObject({
      success: { 0: MARK, 1: "MARK2346" },
      successful: { 0: { key: MARK, version: 2 }, 1: { version: 3 } },
      failed: {},
      version: 3,
    });
    const change = { key: MARK, version: 2, annotationComment: "A comment" };
    const { successful } = await post([change]);
    const { dateModified, ...kept } = created.successful[0]!.data;
    expect(successful[0]!.data).toMatchObject({
      ...kept,
      ...change,
      version: 4,
    });
    expect(successful[0]!.data.dateModified).not.toBe(dateModified);
    expect(api.user.items.get(MARK)?.data).toEqual(successful[0]!.data);
  });

  it("removes the control characters of each text except tab and line feed (model/Utilities.inc.php:123)", async () => {
    const { post } = openApi();
    const { successful } = await post([
      draft(MARK, {
        annotationComment: "a\u0002b\tc\r\nd\u007f",
        tags: [{ tag: "me\u0000thod" }],
      }),
    ]);
    expect(successful[0]!.data).toMatchObject({
      annotationComment: "ab\tc\nd",
      tags: [{ tag: "method" }],
    });
  });

  it("answers only the key of an object with no change, whose version stays while the library version moves, but takes each list of tags as a change (model/DataObjects.inc.php:326, 367, model/Item.inc.php:3668, 3847-3866)", async () => {
    const { api, post } = openApi();
    const tags = [{ tag: "method", type: 0 }];
    await post([draft(MARK, { tags })]);
    const color = { key: MARK, version: 2, annotationColor: "#ffd400" };
    expect(await post([color])).toMatchObject({
      successful: {},
      unchanged: { 0: MARK },
      version: 3,
    });
    expect(api.user.items.get(MARK)?.version).toBe(2);
    const tagged = await post([{ ...color, tags }]);
    expect(tagged.successful[0]).toMatchObject({
      version: 4,
      data: { tags: [{ tag: "method" }] },
    });
  });

  it("refuses an old version, a version of no item and a key with no version, and saves the other objects of the request (model/API.inc.php:1271, 1285, 1301)", async () => {
    const { post } = openApi();
    await post([draft(MARK)]);
    const { version: _version, ...unversioned } = draft("MARK2346");
    const report = await post([
      draft(MARK),
      { key: "MARK2346", version: 1, annotationComment: "" },
      unversioned,
      draft("MARK2346"),
    ]);
    expect(report).toMatchObject({
      failed: { 0: { code: 412 }, 1: { code: 404 }, 2: { code: 428 } },
      success: { 3: "MARK2346" },
      version: 3,
    });
  });

  it.each([
    {
      name: "no parent in the library",
      source: "model/Errors.inc.php:132-134",
      change: { parentItem: "NQPDF234" },
      refused: { code: 409, data: { parentItem: "NQPDF234" } },
    },
    {
      name: "a tag of more than 255 characters",
      source: "model/Tag.inc.php:721",
      change: { tags: [{ tag: "t".repeat(256) }] },
      refused: { code: 413 },
    },
    {
      name: "a page label of more than 50 bytes",
      source: "model/Item.inc.php:3631",
      change: { annotationPageLabel: "é".repeat(26) },
      refused: { code: 400 },
    },
    {
      name: "a position of more than 65535 bytes",
      source: "model/Item.inc.php:3644",
      change: { annotationPosition: "1".repeat(65536) },
      refused: { code: 400 },
    },
    {
      name: "a sort index of another form",
      source: "model/Item.inc.php:3602",
      change: { annotationSortIndex: "0|0|0" },
      refused: { code: 400 },
    },
    {
      name: "a color in capitals",
      source: "model/Item.inc.php:3591",
      change: { annotationColor: "#FFD400" },
      refused: { code: 400 },
    },
    {
      name: "a quote on a note",
      source: "model/Items.inc.php:2495",
      change: { annotationType: "note" },
      refused: { code: 400 },
    },
  ])("refuses $name ($source)", async ({ change, refused }) => {
    const { api, post } = openApi();
    const { failed } = await post([draft(MARK, change)]);
    expect(failed).toMatchObject({ 0: refused });
    expect(api.user.items.has(MARK)).toBe(false);
    expect(api.user.version).toBe(1);
  });

  it("cuts a quote at 7500 characters (model/Item.inc.php:3628)", async () => {
    const { post } = openApi();
    const { successful } = await post([
      draft(MARK, { annotationText: "𝑥".repeat(7501) }),
    ]);
    expect(successful[0]!.data.annotationText).toBe("𝑥".repeat(7500));
  });

  it("refuses a request that is not a list, or has more than 50 objects (model/DataObjects.inc.php:441, 445)", async () => {
    const { send } = openApi();
    expect(await send("POST", USER_ITEMS, { body: draft(MARK) })).toMatchObject(
      { status: 400 },
    );
    const body = Array.from({ length: 51 }, () => draft(MARK));
    expect(await send("POST", USER_ITEMS, { body })).toMatchObject({
      status: 413,
    });
  });

  it("does not create an annotation that is in the trash, and takes it out with its version (model/API.inc.php:1271, model/Items.inc.php:1907)", async () => {
    const { api, post } = openApi();
    await post([draft(MARK)]);
    const version = api.user.trashItem(MARK);
    expect(await post([draft(MARK)])).toMatchObject({
      failed: { 0: { code: 412 } },
    });
    const { successful } = await post([{ key: MARK, version, deleted: 0 }]);
    expect(successful[0]!.data).not.toHaveProperty("deleted");
  });
});

describe("a write of a paper and its file", () => {
  const PAPER = "PAPR2345";
  const paper = (collections: readonly string[] = []) => ({
    key: PAPER,
    version: 0,
    itemType: "document",
    title: "A paper",
    collections,
  });

  it("puts a file under a paper of the same request, counts it there, and takes it out (model/Items.inc.php:1699, 1811, model/Item.inc.php:4458)", async () => {
    const { api, post, send } = openApi();
    api.user.putCollection({
      key: "CLLC2345",
      name: "Inbox",
      parentCollection: false,
    });
    const made = await post([
      paper(["CLLC2345"]),
      { key: PDF, version: 1, parentItem: PAPER, collections: [] },
    ]);
    expect(made.successful).toMatchObject({
      0: { version: 3, data: { title: "A paper", collections: ["CLLC2345"] } },
      1: { version: 4, data: { parentItem: PAPER } },
    });
    expect(made.successful[1]!.data).not.toHaveProperty("collections");
    const { text } = await send("GET", `${USER_ITEMS}?itemKey=${PAPER}`);
    expect(JSON.parse(text)).toMatchObject([
      { version: 3, meta: { numChildren: 1 } },
    ]);

    const { successful } = await post([
      { key: PDF, version: 4, parentItem: false, collections: ["CLLC2345"] },
      { key: PAPER, version: 3, deleted: 1 },
    ]);
    expect(successful[0]!.data).toMatchObject({ collections: ["CLLC2345"] });
    expect(successful[0]!.data).not.toHaveProperty("parentItem");
    expect(successful[1]!.data).toMatchObject({ deleted: 1 });
  });

  it("counts a child in the trash, and a note only for a key that reads notes (model/Item.inc.php:2848, 3057, 4161)", async () => {
    const { api, addKey, post, send } = openApi();
    await post([
      paper(),
      { key: PDF, version: 1, parentItem: PAPER, collections: [] },
    ]);
    api.user.putItem({ key: "NTEA2345", itemType: "note", parentItem: PAPER });
    api.user.trashItem("NTEA2345");
    const countFor = async (notes: boolean) => {
      const reader = addKey({ user: { library: true, notes } });
      const { text } = await send("GET", `${USER_ITEMS}?itemKey=${PAPER}`, {
        headers: { "Zotero-API-Key": reader },
      });
      const [item] = JSON.parse(text) as [{ meta: { numChildren: number } }];
      return item.meta.numChildren;
    };
    expect(await countFor(true)).toBe(2);
    expect(await countFor(false)).toBe(1);
  });

  it.each([
    {
      name: "a parent that is not in the library",
      source: "model/Errors.inc.php:132-134",
      change: { parentItem: PAPER },
      code: 409,
    },
    {
      name: "a file as the parent",
      source: "model/Errors.inc.php:147-154",
      change: { parentItem: "PDFB2345" },
      code: 409,
    },
    {
      name: "a collection that is not in the library",
      source: "model/Item.inc.php:2288",
      change: { collections: ["CLLC2345"] },
      code: 409,
    },
    {
      name: "a file under a paper and in a collection",
      source: "model/Items.inc.php:2174",
      change: { parentItem: PAPER, collections: ["CLLC2345"] },
      code: 400,
    },
  ])("refuses $name ($source)", async ({ change, code }) => {
    const { api, post } = openApi();
    api.user.putItem({ key: "PDFB2345", itemType: "attachment" });
    const { failed } = await post([{ key: PDF, version: 1, ...change }]);
    expect(failed).toMatchObject({ 0: { code } });
    expect(api.user.items.get(PDF)?.version).toBe(1);
  });
});

describe("a write of the last read", () => {
  const SETTING = `/users/1000001/settings/lastRead_g${GROUP.id}_${PDF}`;

  it.each([
    { name: "text", source: "2478", change: { lastRead: "today" } },
    {
      name: "the read of a paper",
      source: "2467",
      change: { key: "PAPR2345", version: 0, itemType: "document", lastRead: 9 },
    },
  ])(
    "keeps it with a file of My Library, and refuses $name (model/Items.inc.php:$source)",
    async ({ change }) => {
      const { post } = openApi();
      const { failed } = await post([{ key: PDF, version: 1, ...change }]);
      expect(failed).toMatchObject({ 0: { code: 400 } });
      const { successful } = await post([
        { key: PDF, version: 1, lastRead: 1789573941 },
      ]);
      expect(successful[0]!.data).toMatchObject({ lastRead: 1789573941 });
    },
  );

  it("refuses it with a file of a group (model/Items.inc.php:2471)", async () => {
    const { post } = openApi();
    const { failed } = await post([{ key: PDF, version: 1, lastRead: 9 }], {
      path: GROUP_ITEMS,
    });
    expect(failed).toMatchObject({ 0: { code: 400 } });
  });

  it("keeps the read of a file of a group in a setting of My Library, under the version that the writer read (controllers/SettingsController.php:66, 105, controllers/ApiController.php:1253, 1266)", async () => {
    const { api, send } = openApi();
    const put = (value: unknown, version: number, path = SETTING) =>
      send("PUT", path, { body: { value, version } });
    expect(await send("GET", SETTING)).toMatchObject({ status: 404 });
    expect(await put(10, 4)).toMatchObject({ status: 412 });

    const made = await put(10, 0);
    expect(made).toMatchObject({ status: 204, version: api.user.version });
    const { text } = await send("GET", SETTING);
    expect(JSON.parse(text)).toEqual({ value: 10, version: made.version });
    expect(await put(20, made.version - 1)).toMatchObject({ status: 412 });
    expect(await put(10, made.version)).toMatchObject({
      status: 204,
      version: made.version,
    });
  });

  it("refuses a setting that is no integer, or is in a group (model/Settings.inc.php:245, model/Setting.inc.php:140)", async () => {
    const { send } = openApi();
    const inGroup = SETTING.replace("/users/1000001", `/groups/${GROUP.id}`);
    for (const [path, value] of [
      [SETTING, "today"],
      [inGroup, 10],
    ] as const)
      expect(
        await send("PUT", path, { body: { value, version: 0 } }),
      ).toMatchObject({ status: 400 });
  });
});

describe("a delete of an annotation", () => {
  it("needs a version, refuses an old one or one of no item, and enters the key in the deletions until a create uses it again (controllers/ApiController.php:1141, 1221, 1253, 1266, model/DataObjects.inc.php:730, model/Item.inc.php:1184)", async () => {
    const { send, post, remove } = openApi();
    const deleted = async () =>
      (
        JSON.parse(
          (await send("GET", "/users/1000001/deleted?since=0")).text,
        ) as { items: string[] }
      ).items;
    await post([draft(MARK)]);
    expect(await send("DELETE", `${USER_ITEMS}/${MARK}`)).toMatchObject({
      status: 428,
    });
    expect(await remove(1)).toMatchObject({ status: 412 });
    expect(await remove(2)).toMatchObject({ status: 204, version: 3 });
    expect(await deleted()).toEqual([MARK]);
    expect(await remove(3)).toMatchObject({ status: 412 });
    await post([draft(MARK)]);
    expect(await deleted()).toEqual([]);
  });

  it("keeps the first author of a group annotation for a create with the same key (model/Item.inc.php:1166-1193, 4411-4438, model/DataObjects.inc.php:730-742)", async () => {
    const { addKey, post, remove } = openApi();
    const path = GROUP_ITEMS;
    const other = addKey(
      { groups: { [GROUP.id]: { library: true, write: true } } },
      { userID: 1000002, username: "colleague" },
    );
    const created = await post([draft(MARK)], { path });
    expect(created.successful[0]!.meta).toEqual({
      createdByUser: { id: 1000001, username: "researcher", name: "" },
    });
    await remove(2, path);
    const again = await post([draft(MARK)], { path, as: other });
    expect(again.successful[0]!.meta).toMatchObject({
      createdByUser: { id: 1000001 },
      lastModifiedByUser: { id: 1000002 },
    });
  });
});

describe("the access of a key", () => {
  it("refuses a request with no key or with a key that cannot write (controllers/ApiController.php:332, controllers/ItemsController.php:35)", async () => {
    const { api, addKey, send } = openApi();
    const reader = addKey({ user: { library: true, write: false } });
    const answer = await send("POST", USER_ITEMS, {
      body: [draft(MARK)],
      headers: { "Zotero-API-Key": reader },
    });
    expect(answer).toMatchObject({ status: 403, text: "Write access denied" });
    const anonymous = await api.handle(
      new Request(`https://api.zotero.org${USER_ITEMS}`, {
        method: "POST",
        headers: { "Zotero-API-Version": "3" },
        body: "[]",
      }),
    );
    expect(anonymous.status).toBe(403);
  });

  it("in a group whose members cannot edit, refuses the request of a key for all groups, and each saved object of a key for this group, but not its delete (model/Permissions.inc.php:143, 163, model/Item.inc.php:1064, model/DataObjects.inc.php:577, 598)", async () => {
    const { addKey, group, send, post, remove } = openApi({
      owner: 1000009,
      libraryEditing: "admins",
    });
    expect(
      await send("POST", GROUP_ITEMS, { body: [draft(MARK)] }),
    ).toMatchObject({ status: 403 });
    const named = addKey({
      groups: { [GROUP.id]: { library: true, write: true } },
    });
    const refused = await post([draft(MARK)], { path: GROUP_ITEMS, as: named });
    expect(refused.failed).toMatchObject({ 0: { code: 403 } });
    const version = group.putItem(draft(MARK));
    expect(await remove(version, GROUP_ITEMS, named)).toMatchObject({
      status: 204,
    });
  });
});

it.effect(
  "serves the write contract over HTTP, and saves a write whose answer is lost",
  () =>
    Effect.gen(function* () {
      const { api, key } = openApi();
      const server = yield* Effect.acquireRelease(
        Effect.promise(() => startFakeZoteroServer(api)),
        (started) => Effect.promise(() => started.close()),
      );
      const { webWrite } = yield* makeClient(ZoteroWebApi, {
        baseUrl: server.url,
        transformClient: HttpClient.mapRequest(
          HttpClientRequest.setHeader("Zotero-API-Key", key),
        ),
      });
      const params = { libraryType: "users", libraryID: api.userID } as const;
      const frames: string[] = [];
      using _stream = api.onWriteFrame((frame) => frames.push(frame));
      api.inject({
        match: ({ method }) => method === "POST",
        loseAnswer: true,
      });
      const create = webWrite.writeItems({
        params,
        payload: [{ ...draft(MARK), version: 0 }],
      });
      const lost = yield* Effect.flip(create);
      expect(lost).toMatchObject({ reason: { _tag: "TransportError" } });
      expect(api.user.items.get(MARK)?.version).toBe(2);
      const repeated = yield* create;
      expect(repeated.body.failed[0]).toMatchObject({ code: 412 });
      const { body } = yield* webWrite.writeItems({
        params,
        payload: [{ key: MARK, version: 2, annotationComment: "A comment" }],
      });
      expect(body.successful[0]?.data.annotationComment).toBe("A comment");
      const remove = (version: number) =>
        webWrite.deleteItem({
          params: { ...params, itemKey: MARK },
          headers: { "if-unmodified-since-version": version },
        });
      const refused = yield* Effect.flip(remove(2));
      expect(refused).toMatchObject({ _tag: "PreconditionFailed" });
      const removed = yield* remove(3);
      expect(removed.headers["last-modified-version"]).toBe(4);
      // One event for each request that moved the library version
      // (controllers/ApiController.php:1557-1569).
      const events = yield* Schema.decodeEffect(
        Schema.Array(Schema.fromJsonString(StreamEvent)),
      )(frames);
      expect(events).toEqual(
        [2, 3, 4].map((version) => ({
          event: "topicUpdated",
          topic: "/users/1000001",
          version,
        })),
      );
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
);
