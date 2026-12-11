import { expect, it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";

import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import {
  FAKE_FILE_HOST,
  FakeZoteroApi,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api";
import type { FakeRule } from "@zotlit/web-library/fake-zotero-api";
import type { Group } from "@zotlit/zotero-api";
import publicGroup from "@zotlit/zotero-api/fixtures/web-api-public-group.json" with { type: "json" };

import type { ZoteroStorageAttachment } from "./zotero-storage.ts";
import { makeZoteroStorage, WHOLE_FILE_LIMIT } from "./zotero-storage.ts";

import { Md5 } from "#worker/attachment-file/source.ts";

const PUBLIC_GROUP = publicGroup.group as Group;
const USER_ID = 7654321;
const GROUP_ID = 4242;
const KEY = "k3yOfTheReader0123456789";
const PDF = new TextEncoder().encode("%PDF-1.7 a file in Zotero storage");
const md5Of = (bytes: Uint8Array) =>
  Schema.decodeSync(Md5)(createHash("md5").update(bytes).digest("hex"));

interface Stored {
  readonly key: string;
  readonly bytes?: Uint8Array;
  /** The size that the file host has; the bytes' length by default. */
  readonly size?: number;
  readonly linkMode?: string;
  /** Holds no file in Zotero storage, as for a file synced through WebDAV. */
  readonly unstored?: boolean;
  readonly group?: boolean;
}

/**
 * The Zotero storage source over the fake Web API: `fetch` carries the Web
 * API requests and records each `redirect`; `files` is the requestUrl client
 * of the device over the fake file host.
 */
function standOf(
  files: readonly Stored[],
  options: { offline?: boolean } = {},
) {
  const api = new FakeZoteroApi({ userID: USER_ID, username: "reader" });
  api.addKey(KEY, READ_ALL_ACCESS);
  const group = api.addGroup({
    ...PUBLIC_GROUP,
    id: GROUP_ID,
    data: { ...PUBLIC_GROUP.data, id: GROUP_ID, libraryReading: "all" },
  });
  for (const stored of files) {
    const bytes = stored.bytes ?? PDF;
    (stored.group ? group : api.user).putItem(
      {
        key: stored.key,
        itemType: "attachment",
        linkMode: stored.linkMode ?? "imported_file",
        contentType: "application/pdf",
        filename: `${stored.key}.pdf`,
      },
      {},
      stored.unstored
        ? { file: null }
        : { file: { size: stored.size ?? bytes.byteLength, bytes } },
    );
  }
  const redirects: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    redirects.push(String(init?.redirect));
    if (options.offline) throw new TypeError("Failed to fetch");
    return api.handle(new Request(input, init));
  };
  const send = async ({
    url,
    method,
    headers,
  }: RequestUrlParam): Promise<RequestUrlResponse> => {
    if (options.offline) throw new Error("net::ERR_INTERNET_DISCONNECTED");
    const response = await api.handle(new Request(url, { method, headers }));
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      arrayBuffer: await response.arrayBuffer(),
      json: undefined,
      text: "",
    };
  };
  const make = makeZoteroStorage({ fetch, files: requestUrlHttpClient(send) });
  const access = { apiKey: Redacted.make(KEY), baseUrl: api.baseUrl };
  const sent = () =>
    api.requests.map(({ host, method, path, key }) => ({
      to: host === FAKE_FILE_HOST ? "files" : "api",
      method,
      file: path.endsWith("/file/view/url"),
      key,
    }));
  return { api, make, access, redirects, sent };
}

const attachment = (
  key: string,
  overrides: Partial<ZoteroStorageAttachment> = {},
): ZoteroStorageAttachment => ({
  library: { type: "users", id: USER_ID },
  key,
  linkMode: 0,
  file: { md5: md5Of(PDF), size: PDF.byteLength },
  name: `${key}.pdf`,
  ...overrides,
});

const ADDRESS = { to: "api", method: "GET", file: true, key: "valid" };
const HEAD = { to: "files", method: "HEAD", file: false, key: "absent" };
const GET = { to: "files", method: "GET", file: false, key: "absent" };

it.effect(
  "opens a file in Zotero storage: the key goes to the Web API alone with redirect error, the file host gets HEAD and one GET with no key, and the md5 matches",
  () =>
    Effect.gen(function* () {
      const stand = standOf([{ key: "PDF2STOR" }]);
      const storage = yield* stand.make;
      const answer = yield* storage.locate(
        stand.access,
        attachment("PDF2STOR"),
      );
      if (answer.kind !== "file" || answer.source.kind !== "whole")
        return expect.fail("no whole file");
      const located = stand.sent();
      const bytes = yield* answer.source.download;
      expect({
        name: answer.name,
        size: answer.source.size,
        md5: answer.source.md5,
        located,
        sent: stand.sent(),
        bytes,
        redirects: stand.redirects,
        fileHeaders: stand.api.requests
          .filter(({ host }) => host === FAKE_FILE_HOST)
          .map(({ headers }) => Object.keys(headers)),
      }).toEqual({
        name: "PDF2STOR.pdf",
        size: PDF.byteLength,
        md5: md5Of(PDF),
        located: [ADDRESS, HEAD],
        sent: [ADDRESS, HEAD, GET],
        bytes: PDF,
        redirects: ["error"],
        fileHeaders: [[], []],
      });
    }),
);

it.effect(
  "downloads a file of exactly 20 MiB, and sends no GET for 20 MiB and one byte",
  () =>
    Effect.gen(function* () {
      const whole = new Uint8Array(WHOLE_FILE_LIMIT);
      const over = new Uint8Array(WHOLE_FILE_LIMIT + 1);
      const stand = standOf([
        { key: "LIMIT234", bytes: whole },
        { key: "OVER2345", bytes: over },
      ]);
      const storage = yield* stand.make;
      const unknownSize = (bytes: Uint8Array) => ({
        file: { md5: md5Of(bytes), size: null },
      });
      const atLimit = yield* storage.locate(
        stand.access,
        attachment("LIMIT234", unknownSize(whole)),
      );
      if (atLimit.kind !== "file" || atLimit.source.kind !== "whole")
        return expect.fail("20 MiB was refused");
      const downloaded = yield* atLimit.source.download;
      const atLimitSent = stand.sent();
      stand.api.clearRequests();
      const overLimit = yield* storage.locate(
        stand.access,
        attachment("OVER2345", unknownSize(over)),
      );
      expect({
        size: atLimit.source.size,
        downloaded: downloaded.byteLength,
        atLimitSent,
        overLimit,
        overLimitSent: stand.sent(),
      }).toEqual({
        size: 20_971_520,
        downloaded: 20_971_520,
        atLimitSent: [ADDRESS, HEAD, GET],
        overLimit: {
          kind: "unavailable",
          reason: {
            kind: "over-size-limit",
            size: 20_971_521,
            limit: 20_971_520,
          },
        },
        overLimitSent: [ADDRESS, HEAD],
      });
    }),
);

it.effect(
  "answers with no request an attachment with no md5, a linked file, and a file whose size the replica knows to be over the limit",
  () =>
    Effect.gen(function* () {
      const stand = standOf([{ key: "PDF2STOR" }]);
      const storage = yield* stand.make;
      const answers = yield* Effect.forEach(
        [
          attachment("PDF2STOR", { file: null }),
          attachment("PDF2STOR", { linkMode: 2 }),
          attachment("PDF2STOR", {
            file: { md5: md5Of(PDF), size: WHOLE_FILE_LIMIT + 1 },
          }),
        ],
        (one) => storage.locate(stand.access, one),
        { concurrency: 1 },
      );
      expect({ answers, sent: stand.sent() }).toEqual({
        answers: [
          { kind: "unavailable", reason: { kind: "not-in-source" } },
          { kind: "unavailable", reason: { kind: "not-in-source" } },
          {
            kind: "unavailable",
            reason: {
              kind: "over-size-limit",
              size: WHOLE_FILE_LIMIT + 1,
              limit: WHOLE_FILE_LIMIT,
            },
          },
        ],
        sent: [],
      });
    }),
);

it.effect(
  "gives each reason of Zotero: no file in its storage, no file access for the key, no size from the file host, offline",
  () =>
    Effect.gen(function* () {
      const stand = standOf([
        { key: "WEBDAV23", unstored: true },
        { key: "GROUP234", group: true },
        { key: "NOSIZE23" },
      ]);
      // A key that reads the public group, of a user who is not a member.
      const outsider = "k3yOfAnOutsider012345678";
      stand.api.addKey(
        outsider,
        { groups: { all: { library: true } } },
        { userID: 1000002, username: "outsider" },
      );
      stand.api.inject({
        match: ({ host, method }) =>
          host === FAKE_FILE_HOST && method === "HEAD",
        answer: { status: 200, headers: {} },
      } satisfies FakeRule);
      const storage = yield* stand.make;
      const notStored = yield* storage.locate(
        stand.access,
        attachment("WEBDAV23"),
      );
      const noFiles = yield* storage.locate(
        { ...stand.access, apiKey: Redacted.make(outsider) },
        attachment("GROUP234", { library: { type: "groups", id: GROUP_ID } }),
      );
      const noSize = yield* storage.locate(
        stand.access,
        attachment("NOSIZE23"),
      );
      const offline = standOf([{ key: "PDF2STOR" }], { offline: true });
      const unreachable = yield* (yield* offline.make).locate(
        offline.access,
        attachment("PDF2STOR"),
      );
      expect({
        reasons: [notStored, noFiles, noSize, unreachable].map((answer) =>
          answer.kind === "unavailable" ? answer.reason : answer.kind,
        ),
        gets: stand
          .sent()
          .filter(({ to, method }) => to === "files" && method === "GET"),
      }).toEqual({
        reasons: [
          { kind: "not-in-source" },
          { kind: "no-file-access" },
          { kind: "over-size-limit", size: null, limit: WHOLE_FILE_LIMIT },
          { kind: "offline" },
        ],
        gets: [],
      });
    }),
);

it.effect(
  "pauses for Backoff on any answer, for a 429 and for a 503 with Retry-After, and answers rate-limited with no request while the pause holds",
  () =>
    Effect.gen(function* () {
      const stand = standOf([
        { key: "PDF2STOR" },
        { key: "MISSING2", unstored: true },
      ]);
      const storage = yield* stand.make;
      const locate = (key = "PDF2STOR") =>
        Effect.map(storage.locate(stand.access, attachment(key)), (answer) =>
          answer.kind === "unavailable" ? answer.reason.kind : answer.kind,
        );
      const requests = () =>
        stand.sent().filter(({ to }) => to === "api").length;
      const seen: [string, number][] = [];
      const step = (key?: string) =>
        Effect.map(locate(key), (answer) => {
          seen.push([answer, requests()]);
        });

      stand.api.inject({
        match: ({ path }) => path.endsWith("/MISSING2/file/view/url"),
        backoff: 60,
      });
      yield* step("MISSING2");
      yield* step();
      yield* TestClock.adjust("60 seconds");
      yield* step();

      stand.api.inject({
        match: ({ path }) => path.endsWith("/file/view/url"),
        answer: {
          status: 429,
          headers: { "Retry-After": "5" },
          body: "Too many",
        },
      });
      yield* step();
      yield* step();
      yield* TestClock.adjust("5 seconds");
      yield* step();

      stand.api.inject({
        match: ({ path }) => path.endsWith("/file/view/url"),
        answer: { status: 503, headers: { "Retry-After": "7" } },
      });
      yield* step();
      yield* step();
      yield* TestClock.adjust("7 seconds");
      yield* step();

      expect(seen).toEqual([
        ["not-in-source", 1],
        ["rate-limited", 1],
        ["file", 2],
        ["rate-limited", 3],
        ["rate-limited", 3],
        ["file", 4],
        ["rate-limited", 5],
        ["rate-limited", 5],
        ["file", 6],
      ]);
    }),
);

it.effect(
  "fails a download as changed when its bytes are not the file that the replica names",
  () =>
    Effect.gen(function* () {
      const other = new TextEncoder().encode("%PDF-1.7 a newer file, longer");
      const same = new TextEncoder().encode(
        "%PDF-1.7 a file in Zotero storagX",
      );
      const stand = standOf([
        { key: "LONGER23", bytes: other },
        { key: "SAMELEN2", bytes: same },
      ]);
      const storage = yield* stand.make;
      const reasons = yield* Effect.forEach(
        ["LONGER23", "SAMELEN2"],
        (key) =>
          Effect.gen(function* () {
            const answer = yield* storage.locate(
              stand.access,
              attachment(key, { file: { md5: md5Of(PDF), size: null } }),
            );
            if (answer.kind !== "file" || answer.source.kind !== "whole")
              return expect.fail("no whole file");
            const error = yield* Effect.flip(answer.source.download);
            return error.reason;
          }),
        { concurrency: 1 },
      );
      expect(reasons).toEqual(["changed", "changed"]);
    }),
);

it.effect(
  "asks for the address again before a download that starts 45 seconds after it was given",
  () =>
    Effect.gen(function* () {
      const stand = standOf([{ key: "PDF2STOR" }]);
      const storage = yield* stand.make;
      const answer = yield* storage.locate(
        stand.access,
        attachment("PDF2STOR"),
      );
      if (answer.kind !== "file" || answer.source.kind !== "whole")
        return expect.fail("no whole file");
      yield* TestClock.adjust("45 seconds");
      const bytes = yield* answer.source.download;
      expect({ bytes, sent: stand.sent() }).toEqual({
        bytes: PDF,
        sent: [ADDRESS, HEAD, ADDRESS, HEAD, GET],
      });
    }),
);

it.effect(
  "puts neither the key nor the signed address in a log, an error or an answer",
  () =>
    Effect.gen(function* () {
      using logs = captureLogRecords();
      const stand = standOf([
        { key: "PDF2STOR" },
        { key: "BROKEN23", bytes: new TextEncoder().encode("other bytes") },
      ]);
      stand.api.inject({
        match: ({ host, method }) =>
          host === FAKE_FILE_HOST && method === "GET",
        answer: { status: 500 },
      });
      const storage = yield* stand.make;
      const outcomes: unknown[] = [];
      for (const key of ["PDF2STOR", "BROKEN23", "PDF2STOR"]) {
        const answer = yield* storage.locate(stand.access, attachment(key));
        outcomes.push(answer);
        if (answer.kind === "file" && answer.source.kind === "whole") {
          const downloaded = yield* Effect.exit(answer.source.download);
          outcomes.push(downloaded);
        }
      }
      const offline = standOf([{ key: "PDF2STOR" }], { offline: true });
      const unreachable = yield* offline.make;
      const offlineExit = yield* Effect.exit(
        unreachable.locate(offline.access, attachment("PDF2STOR")),
      );
      outcomes.push(offlineExit);
      const told = JSON.stringify([
        outcomes,
        logs.records.map(({ text, properties }) => [text, properties]),
      ]);
      expect({
        logged: logs.records.some(({ text }) => text.includes("file address")),
        key: told.includes(KEY),
        host: told.includes("files.zotero.net"),
        signed: told.includes("signed-"),
      }).toEqual({ logged: true, key: false, host: false, signed: false });
    }),
);
