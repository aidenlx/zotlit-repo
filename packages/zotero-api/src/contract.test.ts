import { describe, expect, it } from "@effect/vitest";
import { Effect, Predicate, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { readdirSync, readFileSync } from "node:fs";

import {
  Collection,
  DeletionList,
  Group,
  Item,
  localOrigin,
  VersionMap,
  ZoteroLocalApi,
} from "./index.ts";
import { Library } from "./object.ts";

const fixtures = new URL("../fixtures/", import.meta.url);
const read = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(path, fixtures), "utf8"));

const Recorded = Schema.Struct({
  request: Schema.Struct({
    method: Schema.Literals(["GET", "POST", "PUT", "DELETE"]),
    path: Schema.String,
  }),
  status: Schema.Int,
  headers: Schema.Record(Schema.String, Schema.String),
  body: Schema.String,
});

const recorded = new Map(
  readdirSync(new URL("live/", fixtures)).map((name) => [
    name.replace(/\.json$/, ""),
    Schema.decodeUnknownSync(Recorded)(read(`live/${name}`)),
  ]),
);

function response(name: string) {
  const answer = recorded.get(name)!;
  const request = HttpClientRequest.make(answer.request.method)(
    localOrigin(23119) + answer.request.path,
  );
  const empty = answer.status === 204 || answer.body === "";
  return HttpClientResponse.fromWeb(
    request,
    new Response(empty ? null : answer.body, {
      status: answer.status,
      headers: answer.headers,
    }),
  );
}

const decoder = HttpApiClient.decodeResponse;
const decoders = {
  "localRead.root": decoder(ZoteroLocalApi, {
    group: "localRead",
    endpoint: "root",
  }),
  "localRead.item": decoder(ZoteroLocalApi, {
    group: "localRead",
    endpoint: "item",
  }),
  "localRead.children": decoder(ZoteroLocalApi, {
    group: "localRead",
    endpoint: "children",
  }),
  "localRead.setting": decoder(ZoteroLocalApi, {
    group: "localRead",
    endpoint: "setting",
  }),
  "localRead.cslItems": decoder(ZoteroLocalApi, {
    group: "localRead",
    endpoint: "cslItems",
  }),
  "localWrite.authorize": decoder(ZoteroLocalApi, {
    group: "localWrite",
    endpoint: "authorize",
  }),
  "localWrite.createItems": decoder(ZoteroLocalApi, {
    group: "localWrite",
    endpoint: "createItems",
  }),
  "localWrite.writeSetting": decoder(ZoteroLocalApi, {
    group: "localWrite",
    endpoint: "writeSetting",
  }),
  "localWrite.deleteItem": decoder(ZoteroLocalApi, {
    group: "localWrite",
    endpoint: "deleteItem",
  }),
  "betterBibtex.ready": decoder(ZoteroLocalApi, {
    group: "betterBibtex",
    endpoint: "ready",
  }),
  "betterBibtex.citationKey": decoder(ZoteroLocalApi, {
    group: "betterBibtex",
    endpoint: "citationKey",
  }),
  "betterBibtex.export": decoder(ZoteroLocalApi, {
    group: "betterBibtex",
    endpoint: "export",
  }),
};

const settle =
  <A, E>(
    decode: (
      answer: HttpClientResponse.HttpClientResponse,
    ) => Effect.Effect<A, E>,
  ) =>
  (name: string) =>
    Effect.match(decode(response(name)), {
      onSuccess: () => "decoded",
      onFailure: (error) =>
        Predicate.isTagged(error, "HttpClientError") ||
        Predicate.isTagged(error, "SchemaError")
          ? "undeclared"
          : "refused",
    });

const outcomes: Record<string, (name: string) => Effect.Effect<string>> = {
  "localRead.root": settle(decoders["localRead.root"]),
  "localRead.item": settle(decoders["localRead.item"]),
  "localRead.children": settle(decoders["localRead.children"]),
  "localRead.setting": settle(decoders["localRead.setting"]),
  "localRead.cslItems": settle(decoders["localRead.cslItems"]),
  "localWrite.authorize": settle(decoders["localWrite.authorize"]),
  "localWrite.createItems": settle(decoders["localWrite.createItems"]),
  "localWrite.writeSetting": settle(decoders["localWrite.writeSetting"]),
  "localWrite.deleteItem": settle(decoders["localWrite.deleteItem"]),
  "betterBibtex.ready": settle(decoders["betterBibtex.ready"]),
  "betterBibtex.citationKey": settle(decoders["betterBibtex.citationKey"]),
  "betterBibtex.export": settle(decoders["betterBibtex.export"]),
};

describe("the Web API captures", () => {
  it("decode as items, collections and a group", () => {
    const user = Schema.decodeUnknownSync(
      Schema.Struct({ items: Schema.Array(Item) }),
    )(read("web-api-sandbox-user.json"));
    const group = Schema.decodeUnknownSync(
      Schema.Struct({
        group: Group,
        collections: Schema.Array(Collection),
        items: Schema.Array(Item),
      }),
    )(read("web-api-public-group.json"));
    expect(user.items).toHaveLength(9);
    expect(group.items).toHaveLength(2);
    expect(group.collections).toHaveLength(1);
    expect(group.group.data.name).toBeTypeOf("string");
  });

  it("keep each field that the contract does not name, at every level of a record, and check each named field", () => {
    const [item] = (read("web-api-public-group.json") as { items: unknown[] })
      .items as Record<string, unknown>[];
    const data = item!.data as Record<string, unknown>;
    const record = {
      ...item,
      unnamed: { nested: [1] },
      data: {
        ...data,
        unnamed: "kept",
        creators: [{ creatorType: "author", name: "Name", unnamed: 1 }],
        tags: [{ tag: "tag", unnamed: true }],
      },
    };
    expect(Schema.decodeSync(Schema.toCodecJson(Item))(record)).toEqual(record);
    expect(
      Schema.is(Item)({
        ...record,
        data: { ...record.data, creators: [{ creatorType: 5, name: "Name" }] },
      }),
    ).toBe(false);
  });

  it("refuse a record whose named field, at any level, holds a value of another type", () => {
    const capture = read("web-api-public-group.json") as {
      items: Record<string, unknown>[];
      collections: Record<string, unknown>[];
    };
    const item = capture.items[0]!;
    const data = item.data as Record<string, unknown>;
    const meta = item.meta as Record<string, Record<string, unknown>>;
    const library = item.library as Record<string, unknown>;
    const collection = capture.collections[0]!;
    const wrongData = {
      key: "",
      version: 1.5,
      itemType: 5,
      parentItem: true,
      creators: [{ creatorType: "author" }],
      tags: [{ tag: 1 }],
      collections: [1],
      relations: { "dc:replaces": 5 },
      dateAdded: 1,
      dateModified: 1,
      deleted: 2,
      inPublications: 1,
      note: 1,
      linkMode: 1,
      contentType: 1,
      charset: 1,
      filename: 1,
      path: 1,
      lastRead: "1",
      annotationType: 1,
      annotationAuthorName: 1,
      annotationText: 1,
      annotationComment: 1,
      annotationColor: 1,
      annotationPageLabel: 1,
      annotationSortIndex: 1,
      annotationPosition: 1,
    };
    const wrong = [
      { ...item, key: 5 },
      { ...item, version: "12" },
      { ...item, library: { ...library, type: "org" } },
      { ...item, library: { ...library, id: "4603023" } },
      {
        ...item,
        meta: {
          ...meta,
          createdByUser: { ...meta.createdByUser, username: 5 },
        },
      },
      { ...item, meta: { ...meta, lastModifiedByUser: { id: 1 } } },
      { ...item, meta: { ...meta, createdByUser: undefined } },
      { ...item, data: undefined },
      { ...item, meta: "createdByUser" },
      {
        ...item,
        data: {
          key: data.key,
          version: data.version,
          itemType: data.itemType,
          collections: "ABCD2345",
        },
      },
      { ...item, data: { ...data, tags: [{ type: 1 }] } },
      ...Object.entries(wrongData).map(([name, value]) => ({
        ...item,
        data: { ...data, [name]: value },
      })),
    ];
    for (const record of wrong)
      expect(Schema.is(Item)(record), JSON.stringify(record)).toBe(false);
    expect(Schema.is(Library)({ ...library, id: 4603023.5 })).toBe(false);
    expect(
      Schema.is(Collection)({
        ...collection,
        data: {
          ...(collection.data as Record<string, unknown>),
          parentCollection: true,
        },
      }),
    ).toBe(false);
  });

  it("accept the empty answers of the public group", () => {
    expect(Schema.is(VersionMap)({})).toBe(true);
    expect(
      Schema.is(DeletionList)({
        collections: [],
        items: [],
        searches: [],
        tags: [],
        settings: [],
      }),
    ).toBe(true);
  });

  it("refuse an object without its version or with an empty key, and a version that is not a number", () => {
    const [item] = (read("web-api-public-group.json") as { items: unknown[] })
      .items as Record<string, unknown>[];
    const data = item!.data as Record<string, unknown>;
    expect(Schema.is(Item)({ ...item, version: undefined })).toBe(false);
    expect(Schema.is(Item)({ ...item, key: "" })).toBe(false);
    expect(Schema.is(Item)({ ...item, data: { ...data, key: "" } })).toBe(
      false,
    );
    expect(Schema.is(VersionMap)({ KC6WFG78: "12" })).toBe(false);
  });

  it("refuse a group version map whose key is not a group ID", () => {
    expect(Schema.is(VersionMap)({ "4815": 12 })).toBe(true);
    expect(Schema.is(VersionMap)({ abc: 12 })).toBe(false);
    expect(Schema.is(VersionMap)({ "4815.5": 12 })).toBe(false);
    expect(Schema.is(VersionMap)({ "99999999999999999999": 12 })).toBe(false);
  });

  it("read the md5, mtime and stored size of an attachment's file, and decode an item whose value is not a usable fact", () => {
    const stored = (
      read("web-api-sandbox-user.json") as { items: Record<string, unknown>[] }
    ).items.find((item) => item.key === "SBX9ABCD")!;
    const data = stored.data as Record<string, unknown>;
    const links = stored.links as Record<string, Record<string, unknown>>;
    const decoded = Schema.decodeUnknownSync(Item)(stored);
    expect(decoded.data).toMatchObject({
      md5: "00000000000000000000000000000000",
      mtime: 1700000000000,
    });
    expect(decoded.links?.enclosure?.length).toBe(100000);
    const withData = (change: Record<string, unknown>) => ({
      ...stored,
      data: { ...data, ...change },
    });
    const withLength = (length: unknown) => ({
      ...stored,
      links: { ...links, enclosure: { ...links.enclosure, length } },
    });
    expect(Schema.is(Item)(withData({ md5: null, mtime: null }))).toBe(true);
    const { length: _length, ...zip } = links.enclosure!;
    expect(
      Schema.is(Item)({ ...stored, links: { ...links, enclosure: zip } }),
    ).toBe(true);
    for (const md5 of [
      "0123456789ABCDEF0123456789ABCDEF",
      "0123456789abcdef0123456789abcde",
      "",
      123,
    ])
      expect(Schema.is(Item)(withData({ md5 }))).toBe(true);
    for (const mtime of [-1, 1.5, "1700000000000"])
      expect(Schema.is(Item)(withData({ mtime }))).toBe(true);
    for (const length of [-1, 1.5, "100"])
      expect(Schema.is(Item)(withLength(length))).toBe(true);
  });

  it("keep a link mode and an annotation type that Zotero adds later, which the replica stores as a problem", () => {
    const [item] = (read("web-api-public-group.json") as { items: unknown[] })
      .items as Record<string, unknown>[];
    const data = item!.data as Record<string, unknown>;
    expect(
      Schema.is(Item)({ ...item, data: { ...data, linkMode: "hologram" } }),
    ).toBe(true);
    expect(
      Schema.is(Item)({
        ...item,
        data: { ...data, annotationType: "hologram" },
      }),
    ).toBe(true);
  });
});

describe("the answers of a Paired Zotero 10.0.8 with Better BibTeX 9.0.64", () => {
  for (const [name, { status }] of recorded) {
    const [group = "", endpoint = ""] = name.split(".");
    it.effect(`${name} (${status}) decodes as its endpoint declares`, () =>
      Effect.map(outcomes[`${group}.${endpoint}`]!(name), (outcome) =>
        expect(outcome).toBe(status < 400 ? "decoded" : "refused"),
      ),
    );
  }

  it.effect("reads the server identity from the root", () =>
    Effect.map(
      decoders["localRead.root"](response("localRead.root")),
      (root) => {
        expect(root.headers["zotero-server-id"]).toBe("zotlitserver");
        expect(root.headers["zotero-api-version"]).toBe("3");
      },
    ),
  );

  it.effect("reads the annotations of an attachment and their total", () =>
    Effect.map(
      decoders["localRead.children"](response("localRead.children")),
      (page) => {
        expect(page.headers["total-results"]).toBe(8);
        expect(page.body).toHaveLength(8);
        expect(page.body[0]?.data).toMatchObject({
          itemType: "annotation",
          parentItem: "RGRPDF24",
        });
      },
    ),
  );

  it.effect("reads an attachment", () =>
    Effect.map(
      decoders["localRead.item"](response("localRead.item.attachment")),
      (item) => {
        expect(item.body.data.itemType).toBe("attachment");
        expect(item.body.library).toMatchObject({ type: "user", id: 0 });
      },
    ),
  );

  it.effect(
    "reads an attachment whose md5, mtime and stored size are not usable facts",
    () => {
      const answer = recorded.get("localRead.item.attachment")!;
      const body = JSON.parse(answer.body) as {
        data: Record<string, unknown>;
        links?: Record<string, unknown>;
      };
      const odd = {
        ...body,
        links: { ...body.links, enclosure: { href: "", length: -1 } },
        data: { ...body.data, md5: "not an md5", mtime: 1.5 },
      };
      const request = HttpClientRequest.get(
        localOrigin(23119) + answer.request.path,
      );
      return Effect.map(
        decoders["localRead.item"](
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify(odd), {
              status: answer.status,
              headers: answer.headers,
            }),
          ),
        ),
        (item) =>
          expect(item.body.data).toMatchObject({
            itemType: "attachment",
            md5: "not an md5",
            mtime: 1.5,
          }),
      );
    },
  );

  it.effect("reads the CSL JSON of each item from its JSON text", () =>
    Effect.map(
      decoders["localRead.cslItems"](response("localRead.cslItems")),
      (entries) => {
        const paper = entries.find((entry) => entry.key === "RUGIER24");
        expect(paper?.csljson[0]).toMatchObject({
          id: "rougierTenSimpleRules2014",
          type: "article-journal",
        });
      },
    ),
  );

  it.effect("refuses a read for another server with its text", () =>
    Effect.map(
      Effect.flip(
        decoders["localRead.item"](response("localRead.item.server-changed")),
      ),
      (refusal) =>
        expect(refusal).toEqual({
          _tag: "PreconditionFailed",
          text: "Zotero-Server-ID does not match this server",
        }),
    ),
  );

  it.effect("grants a key, or refuses it as denied", () =>
    Effect.gen(function* () {
      const authorize = decoders["localWrite.authorize"];
      const grant = yield* authorize(response("localWrite.authorize"));
      const denied = yield* Effect.flip(
        authorize(response("localWrite.authorize.denied")),
      );
      expect(grant.body.remember).toBe(true);
      expect(denied).toEqual({ _tag: "Denied" });
    }),
  );

  it.effect(
    "reads the created item, and what a second create of it gives",
    () =>
      Effect.gen(function* () {
        const create = decoders["localWrite.createItems"];
        const created = yield* create(response("localWrite.createItems"));
        const exists = yield* create(
          response("localWrite.createItems.key-exists"),
        );
        const unchanged = yield* create(
          response("localWrite.createItems.unchanged"),
        );
        expect(created.body.successful["0"]?.key).toBe(
          created.body.success["0"],
        );
        expect(created.headers["last-modified-version"]).toBe(4);
        expect(exists.body.failed["0"]).toMatchObject({ code: 412 });
        expect(unchanged.body.unchanged["0"]).toBe(created.body.success["0"]);
      }),
  );

  it.effect("reads the library version after a delete", () =>
    Effect.gen(function* () {
      const remove = decoders["localWrite.deleteItem"];
      const deleted = yield* remove(response("localWrite.deleteItem"));
      const missing = yield* Effect.flip(
        remove(response("localWrite.deleteItem.not-found")),
      );
      expect(deleted.headers["last-modified-version"]).toBe(4);
      expect(missing).toMatchObject({ _tag: "NotFound" });
    }),
  );

  it.effect(
    "reads a synced setting, and the version that a write gave it",
    () =>
      Effect.gen(function* () {
        const read = decoders["localRead.setting"];
        const write = decoders["localWrite.writeSetting"];
        const written = yield* write(response("localWrite.writeSetting"));
        const held = yield* read(response("localRead.setting"));
        const conflict = yield* Effect.flip(
          write(response("localWrite.writeSetting.conflict")),
        );
        const missing = yield* Effect.flip(
          read(response("localRead.setting.not-found")),
        );
        expect(held.body).toEqual({
          value: 1789573942,
          version: written.headers["last-modified-version"],
        });
        expect(conflict).toMatchObject({ _tag: "PreconditionFailed" });
        expect(missing).toMatchObject({ _tag: "NotFound" });
      }),
  );

  it.effect("reads the results and the error envelope of Better BibTeX", () =>
    Effect.gen(function* () {
      const exportItems = decoders["betterBibtex.export"];
      const keys = yield* decoders["betterBibtex.citationKey"](
        response("betterBibtex.citationKey"),
      );
      const exported = yield* exportItems(response("betterBibtex.export"));
      const refused = yield* exportItems(response("betterBibtex.export.error"));
      expect(keys).toMatchObject({
        result: { "1:RUGIER24": "rougierTenSimpleRules2014" },
      });
      expect(exported).toMatchObject({
        result: [{ id: "rougierTenSimpleRules2014" }],
      });
      expect(refused).toMatchObject({ error: { code: -32602 }, id: null });
    }),
  );
});
