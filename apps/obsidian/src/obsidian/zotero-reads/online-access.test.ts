import { expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";

import type { OnlineAccess } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";

import { readOnlineAccess } from "./online-access.ts";

const BASE = "http://zotero-api.test";
const KEY = "invented0key0for0tests00";
const READER = 42;
const OPEN_GROUP = 7;
const ADMINS_ONLY = 8;
const OWN_ADMINS_ONLY = 9;

type KeyAccess = Parameters<FakeZoteroApi["addKey"]>[1];

const zotero = (groupIDs = [OPEN_GROUP, ADMINS_ONLY, OWN_ADMINS_ONLY]) => {
  const api = new FakeZoteroApi({
    userID: READER,
    username: "reader",
    baseUrl: BASE,
  });
  for (const id of groupIDs)
    api.addGroup({
      id,
      version: 1,
      links: {},
      meta: {
        created: "2020-01-01T00:00:00Z",
        lastModified: "2020-01-01T00:00:00Z",
        numItems: 0,
      },
      data: {
        id,
        version: 1,
        name: `Group ${id}`,
        owner: id === OWN_ADMINS_ONLY ? READER : 1,
        type: "Private",
        description: "",
        url: "",
        libraryEditing:
          id === ADMINS_ONLY || id === OWN_ADMINS_ONLY ? "admins" : "members",
        libraryReading: "members",
        fileEditing: "members",
      },
    });
  const read = readOnlineAccess(
    async ({ url, method, headers }) => {
      const answer = await api.handle(new Request(url, { method, headers }));
      return {
        status: answer.status,
        headers: Object.fromEntries(answer.headers),
        arrayBuffer: await answer.arrayBuffer(),
        json: null,
        text: "",
      };
    },
    { apiKey: Redacted.make(KEY), baseUrl: BASE },
  );
  return { api, read };
};

const reads = { library: true, write: false };
const edits = { library: true, write: true };

it.effect.each<[string, KeyAccess, Omit<OnlineAccess, "userID">]>([
  [
    "a read-only key",
    { user: { ...reads, notes: true, files: true }, groups: { all: reads } },
    {
      library: { access: "no-permission", notes: true },
      groups: {
        [OPEN_GROUP]: "no-permission",
        [ADMINS_ONLY]: "group-read-only",
        [OWN_ADMINS_ONLY]: "no-permission",
      },
    },
  ],
  [
    "a key that edits all",
    { user: { ...edits, notes: false, files: true }, groups: { all: edits } },
    {
      library: { access: "edit", notes: false },
      groups: {
        [OPEN_GROUP]: "edit",
        [ADMINS_ONLY]: "group-read-only",
        [OWN_ADMINS_ONLY]: "edit",
      },
    },
  ],
  [
    "a key for named groups only",
    { groups: { [OPEN_GROUP]: edits, [ADMINS_ONLY]: edits } },
    {
      library: null,
      groups: { [OPEN_GROUP]: "edit", [ADMINS_ONLY]: "group-read-only" },
    },
  ],
])("reads what ZotLit may edit with %s", ([, access, expected]) =>
  Effect.gen(function* () {
    const { api, read } = zotero();
    api.addKey(KEY, access);
    const answer = yield* read;
    expect(answer).toEqual({ userID: READER, ...expected });
  }),
);

it.effect("reads every group of a researcher with more than one page", () =>
  Effect.gen(function* () {
    const ids = Array.from({ length: 101 }, (_, index) => 100 + index);
    const { api, read } = zotero(ids);
    api.addKey(KEY, { groups: { all: edits } });
    const access = yield* read;
    expect(access !== "key-refused" && Object.keys(access.groups)).toHaveLength(
      101,
    );
  }),
);

it.effect("tells a refused key from an answer that did not come", () =>
  Effect.gen(function* () {
    const refused = yield* zotero().read;
    expect(refused).toBe("key-refused");
    const offline = yield* Effect.flip(
      readOnlineAccess(() => Promise.reject(new TypeError()), {
        apiKey: Redacted.make(KEY),
        baseUrl: BASE,
      }),
    );
    expect(offline).toMatchObject({
      _tag: "OnlineAccessUnread",
    });
  }),
);
