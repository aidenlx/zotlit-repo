import { expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientError } from "effect/http";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";

import { layerNodeHttpClient } from "@zotlit/obsidian-desktop/http-client-node.ts";
import { fakeFetchClient } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { FileTransfer } from "@zotlit/plugin-kernel/file-transfer.ts";
import { RATE_LIMIT_DELAYS_SECONDS } from "@zotlit/web-library";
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

import { collectWhole, Md5 } from "#worker/attachment-file/source.ts";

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
  readonly linkMode?: string;
  readonly unstored?: boolean;
  readonly group?: boolean;
}

function standOf(
  files: readonly Stored[],
  options: { offline?: boolean; probeStreaming?: boolean } = {},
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
        : { file: { size: bytes.byteLength, bytes } },
    );
  }
  const redirects: string[] = [];
  /** As a page's fetch treats a redirect: it throws for `error`, hands it over for `manual`, and follows it otherwise. */
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (init?.redirect !== undefined) redirects.push(init.redirect);
    if (options.offline) throw new TypeError("Failed to fetch");
    const response = await api.handle(new Request(input, init));
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || location === null)
      return response;
    if (init?.redirect === "error") throw new TypeError("Failed to fetch");
    if (init?.redirect === "manual") return response;
    return api.handle(new Request(location, { ...init, redirect: "manual" }));
  };
  const http = fakeFetchClient(fetch);
  const make = makeZoteroStorage({
    webApi: http,
    files: HttpClient.tap(http, () =>
      Effect.gen(function* () {
        const transfer = yield* FileTransfer;
        if (transfer?.kind === "probe") transfer.route(true);
      }),
    ),
    probeStreaming: options.probeStreaming ?? false,
  });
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

const failureText = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? ""
    : `${Cause.pretty(exit.cause)} ${JSON.stringify(exit.cause)}`;

const ADDRESS = { to: "api", method: "GET", file: true, key: "valid" };
const HEAD = { to: "files", method: "HEAD", file: false, key: "absent" };
const GET = { to: "files", method: "GET", file: false, key: "absent" };

it.effect(
  "opens a file in Zotero storage: the key goes to the Web API alone and follows no redirect, the file host gets HEAD and one GET with no key and can redirect, and the md5 matches",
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
      const bytes = yield* collectWhole(answer.source);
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
        redirects: ["manual"],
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
      const downloaded = yield* collectWhole(atLimit.source);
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
  "streams a desktop PDF above 20 MiB in bounded pieces and withholds the final piece on a wrong hash",
  () =>
    Effect.gen(function* () {
      const bytes = new Uint8Array(WHOLE_FILE_LIMIT + 1);
      bytes.set(PDF);
      const stand = standOf([{ key: "LARGE234", bytes }], {
        probeStreaming: true,
      });
      const storage = yield* stand.make;
      const download = Effect.fnUntraced(function* (
        file: ZoteroStorageAttachment["file"],
      ) {
        const answer = yield* storage.locate(
          stand.access,
          attachment("LARGE234", { file }),
        );
        if (answer.kind !== "file" || answer.source.kind !== "whole")
          return expect.fail("desktop refused a large file");
        const pieces: number[] = [];
        const hash = createHash("md5");
        const result = yield* Effect.exit(
          answer.source.download((chunk) =>
            Effect.sync(() => {
              pieces.push(chunk.length);
              hash.update(chunk);
            }),
          ),
        );
        return { pieces, result, digest: hash.digest("hex") };
      });
      const md5 = md5Of(bytes);
      const ok = yield* download({ md5, size: bytes.length });
      expect(Exit.isSuccess(ok.result)).toBe(true);
      expect(ok.digest).toBe(md5);
      expect(Math.max(...ok.pieces)).toBeLessThanOrEqual(2 * 1024 * 1024);
      const wrong = yield* download({ md5: md5Of(PDF), size: null });
      expect(Exit.isFailure(wrong.result)).toBe(true);
      expect(wrong.pieces.reduce((sum, n) => sum + n, 0)).toBeLessThan(
        bytes.length,
      );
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
      yield* TestClock.adjust("3 seconds");
      yield* step();

      expect(seen).toEqual([
        ["not-in-source", 1],
        ["rate-limited", 1],
        ["file", 2],
        ["rate-limited", 3],
        ["rate-limited", 3],
        ["rate-limited", 3],
        ["file", 4],
        ["rate-limited", 5],
        ["rate-limited", 5],
        ["rate-limited", 5],
        ["file", 6],
      ]);
    }),
);

it.effect(
  "pauses for the first step of the sync's wait after a 429 with no Retry-After",
  () =>
    Effect.gen(function* () {
      const stand = standOf([{ key: "PDF2STOR" }]);
      const storage = yield* stand.make;
      const locate = Effect.map(
        storage.locate(stand.access, attachment("PDF2STOR")),
        (answer) =>
          answer.kind === "unavailable" ? answer.reason.kind : answer.kind,
      );
      stand.api.inject({
        match: ({ path }) => path.endsWith("/file/view/url"),
        answer: { status: 429, body: "Too many" },
        times: 1,
      });
      const refused = yield* locate;
      yield* TestClock.adjust(`${RATE_LIMIT_DELAYS_SECONDS[0] - 1} seconds`);
      const during = yield* locate;
      yield* TestClock.adjust("1 second");
      const after = yield* locate;
      expect([refused, during, after]).toEqual([
        "rate-limited",
        "rate-limited",
        "file",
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
            const error = yield* Effect.flip(collectWhole(answer.source));
            return error.reason;
          }),
        { concurrency: 1 },
      );
      expect(reasons).toEqual(["changed", "changed"]);
    }),
);

const answerOfAddress = (body: string): FakeRule => ({
  match: ({ path }) => path.endsWith("/file/view/url"),
  answer: {
    status: 200,
    headers: { "Content-Type": "application/json" },
    body,
  },
});

it.effect(
  "refuses, with no request to it, a file address that is not one absolute https address with no user or password of at most 4,096 characters, and names neither the address nor its host",
  () =>
    Effect.gen(function* () {
      const long = `${FAKE_FILE_HOST}/signed-x/`;
      const refused = [
        "http://files.zotero.net/signed-x/a.pdf",
        "file:///etc/hosts",
        "javascript:alert(1)",
        "https://user:pw@files.zotero.net/signed-x/a.pdf",
        "https://:pw@files.zotero.net/signed-x/a.pdf",
        "/signed-x/a.pdf",
        "",
        "https://files.zotero.net/signed-x/a.pdf https://evil.example/b",
        "https://files.zotero.net/signed-x/a.pdf\nhttps://evil.example/b",
        `${long}${"a".repeat(4097 - long.length)}`,
        `${long}${"a".repeat(1_000_000)}`,
      ];
      using logs = captureLogRecords();
      const stand = standOf([{ key: "PDF2STOR" }]);
      const storage = yield* stand.make;
      const exits = [];
      for (const body of refused) {
        stand.api.inject(answerOfAddress(`${body}\n`));
        const exit = yield* Effect.exit(
          storage.locate(stand.access, attachment("PDF2STOR")),
        );
        exits.push(exit);
      }
      const toldText = JSON.stringify([
        exits,
        logs.records.map(({ text, properties }) => [text, properties]),
      ]);
      const refusedSent = stand.sent();
      stand.api.clearRequests();
      stand.api.inject(
        answerOfAddress(`${long}${"a".repeat(4096 - long.length)}\n`),
      );
      const atBound = yield* Effect.exit(
        storage.locate(stand.access, attachment("PDF2STOR")),
      );
      expect({
        reasons: exits.map((exit) =>
          Exit.isFailure(exit)
            ? Cause.findErrorOption(exit.cause).pipe(
                Option.map((error) => error.reason),
                Option.getOrNull,
              )
            : "answered",
        ),
        sent: refusedSent,
        told: ["zotero.net", "evil", "signed-x", "hosts", "alert", "pw"].filter(
          (word) => toldText.includes(word),
        ),
        atBound: Exit.isFailure(atBound),
        atBoundSent: stand.sent(),
      }).toEqual({
        reasons: refused.map(() => "failed"),
        sent: refused.map(() => ADDRESS),
        told: [],
        atBound: true,
        atBoundSent: [ADDRESS, HEAD],
      });
    }),
);

it.effect(
  "gives a redirect from the request for a file address the reason of an unusable answer, not offline, and follows it nowhere",
  () =>
    Effect.gen(function* () {
      const stand = standOf([{ key: "PDF2STOR" }]);
      stand.api.inject({
        match: ({ path }) => path.endsWith("/file/view/url"),
        answer: {
          status: 302,
          headers: { Location: "https://evil.example/elsewhere" },
        },
      });
      stand.api.inject({
        match: ({ path }) => path.endsWith("/file/view/url"),
        answer: { status: 500 },
      });
      const storage = yield* stand.make;
      const reasonOf = Effect.map(
        Effect.flip(storage.locate(stand.access, attachment("PDF2STOR"))),
        (error) => error.reason,
      );
      const redirected = yield* reasonOf;
      const unusable = yield* reasonOf;
      expect({
        redirected,
        unusable,
        hosts: [...new Set(stand.api.requests.map(({ host }) => host))],
      }).toEqual({
        redirected: "failed",
        unusable: "failed",
        hosts: [stand.api.baseUrl.replace(/\/$/, "")].map(
          (base) => new URL(base).origin,
        ),
      });
    }),
);

it.effect(
  "sends no GET when the file host gives a size of 0 bytes or one that is not decimal digits, also when the replica names a size",
  () =>
    Effect.forEach(
      ["0", "0x10", "1e3"],
      (length) =>
        Effect.gen(function* () {
          const stand = standOf([{ key: "PDF2STOR" }]);
          stand.api.inject({
            match: ({ host, method }) =>
              host === FAKE_FILE_HOST && method === "HEAD",
            answer: { status: 200, headers: { "Content-Length": length } },
          });
          const storage = yield* stand.make;
          const answer = yield* storage.locate(
            stand.access,
            attachment("PDF2STOR", {
              file: { md5: md5Of(PDF), size: 5 * 1024 * 1024 },
            }),
          );
          expect({ length, answer, sent: stand.sent() }).toEqual({
            length,
            answer: {
              kind: "unavailable",
              reason: {
                kind: "over-size-limit",
                size: null,
                limit: WHOLE_FILE_LIMIT,
              },
            },
            sent: [ADDRESS, HEAD],
          });
        }),
      { concurrency: 1, discard: true },
    ),
);

it.effect(
  "asks for a new address once when the download meets an expired one, checks its size, and downloads; a second expired answer fails the download",
  () =>
    Effect.gen(function* () {
      const expired = (times: number): FakeRule => ({
        match: ({ host, method }) =>
          host === FAKE_FILE_HOST && method === "GET",
        answer: { status: 410, body: "This link has expired" },
        times,
      });
      const stand = standOf([{ key: "PDF2STOR" }]);
      const storage = yield* stand.make;
      const downloadOf = Effect.gen(function* () {
        const answer = yield* storage.locate(
          stand.access,
          attachment("PDF2STOR"),
        );
        if (answer.kind !== "file" || answer.source.kind !== "whole")
          return expect.fail("no whole file");
        return yield* collectWhole(answer.source);
      });
      stand.api.inject(expired(1));
      const renewed = yield* downloadOf;
      const renewedSent = stand.sent();
      stand.api.clearRequests();
      stand.api.inject(expired(2));
      const twice = yield* Effect.flip(downloadOf);
      expect({
        renewed,
        renewedSent,
        twice: twice.reason,
        twiceSent: stand.sent(),
      }).toEqual({
        renewed: PDF,
        renewedSent: [ADDRESS, HEAD, GET, ADDRESS, HEAD, GET],
        twice: "failed",
        twiceSent: [ADDRESS, HEAD, GET, ADDRESS, HEAD, GET],
      });
    }),
);

it.effect(
  "sends no second GET when the new address of an expired one gives a size over the limit, and fails the download as changed",
  () =>
    Effect.gen(function* () {
      const stand = standOf([{ key: "PDF2STOR" }]);
      let heads = 0;
      stand.api.inject({
        match: ({ host, method }) =>
          host === FAKE_FILE_HOST && method === "GET",
        answer: { status: 410, body: "This link has expired" },
      });
      stand.api.inject({
        match: ({ host, method }) =>
          host === FAKE_FILE_HOST && method === "HEAD" && ++heads === 2,
        answer: {
          status: 200,
          headers: { "Content-Length": String(WHOLE_FILE_LIMIT + 5) },
        },
      });
      const storage = yield* stand.make;
      const answer = yield* storage.locate(
        stand.access,
        attachment("PDF2STOR"),
      );
      if (answer.kind !== "file" || answer.source.kind !== "whole")
        return expect.fail("no whole file");
      const error = yield* Effect.flip(collectWhole(answer.source));
      expect({ reason: error.reason, sent: stand.sent() }).toEqual({
        reason: "changed",
        sent: [ADDRESS, HEAD, GET, ADDRESS, HEAD],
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
      stand.api.inject({
        match: ({ host, method }) =>
          host === FAKE_FILE_HOST && method === "HEAD",
        answer: { status: 503 },
        times: 2,
      });
      const storage = yield* stand.make;
      const outcomes: unknown[] = [];
      for (const key of [
        "PDF2STOR",
        "PDF2STOR",
        "PDF2STOR",
        "BROKEN23",
        "PDF2STOR",
      ]) {
        const located = yield* Effect.exit(
          storage.locate(stand.access, attachment(key)),
        );
        outcomes.push(failureText(located));
        if (Exit.isFailure(located)) continue;
        const answer = located.value;
        if (answer.kind !== "file" || answer.source.kind !== "whole") continue;
        const downloaded = yield* Effect.exit(collectWhole(answer.source));
        outcomes.push(failureText(downloaded));
      }
      const offline = standOf([{ key: "PDF2STOR" }], { offline: true });
      const unreachable = yield* offline.make;
      const offlineExit = yield* Effect.exit(
        unreachable.locate(offline.access, attachment("PDF2STOR")),
      );
      outcomes.push(failureText(offlineExit));
      const all = JSON.stringify([
        outcomes,
        logs.records.map(({ text, properties }) => [text, properties]),
      ]);
      expect({
        logged: logs.records.some(({ text }) => text.includes("file address")),
        failures: outcomes.filter(
          (outcome) => typeof outcome === "string" && outcome.length > 0,
        ).length,
        key: all.includes(KEY),
        host: all.includes("files.zotero.net"),
        signed: all.includes("signed-"),
      }).toEqual({
        logged: true,
        failures: 4,
        key: false,
        host: false,
        signed: false,
      });
    }),
);

it.effect(
  "names neither the key nor the signed address when the file host request fails other than offline",
  () =>
    Effect.gen(function* () {
      using logs = captureLogRecords();
      const stand = standOf([{ key: "PDF2STOR" }]);
      const files = HttpClient.make((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.InvalidUrlError({
              request,
              description: `cannot send ${request.url}`,
            }),
          }),
        ),
      );
      const webApi = fakeFetchClient((input, init) =>
        stand.api.handle(new Request(input, init)),
      );
      const storage = yield* makeZoteroStorage({ webApi, files });
      const exit = yield* Effect.exit(
        storage.locate(stand.access, attachment("PDF2STOR")),
      );
      const all = JSON.stringify([
        failureText(exit),
        logs.records.map(({ text, properties }) => [text, properties]),
      ]);
      expect({
        failed: Exit.isFailure(exit),
        key: all.includes(KEY),
        host: all.includes("files.zotero.net"),
        signed: all.includes("signed-"),
      }).toEqual({ failed: true, key: false, host: false, signed: false });
    }),
);

it.effect.each(["SOCKS5 127.0.0.1:1080", "PROXY proxy.example:8080;DIRECT"])(
  "keeps the whole-file limit when %s uses the buffered client",
  (system) =>
    Effect.gen(function* () {
      const size = WHOLE_FILE_LIMIT + 1;
      const calls: string[] = [];
      const node = layerNodeHttpClient({
        proxy: Effect.succeed("system"),
        resolveProxy: async () => system,
        requestUrl: fakeFetchClient(async (input, init) => {
          const request = new Request(input, init);
          calls.push(request.method);
          return new Response(null, {
            headers: { "content-length": String(size) },
          });
        }),
      });
      return yield* Effect.gen(function* () {
        const storage = yield* makeZoteroStorage({
          webApi: fakeFetchClient(
            async () => new Response("https://example.test/file"),
          ),
          files: yield* HttpClient.HttpClient,
          probeStreaming: true,
        });
        const answer = yield* storage.locate(
          { apiKey: Redacted.make(KEY), baseUrl: "https://example.test" },
          attachment("ABCD2345", { file: { md5: md5Of(PDF), size } }),
        );
        expect(answer.kind === "unavailable" && answer.reason).toEqual({
          kind: "over-size-limit",
          size,
          limit: WHOLE_FILE_LIMIT,
        });
        expect(calls).toEqual(["HEAD"]);
      }).pipe(Effect.provide(node));
    }),
);
