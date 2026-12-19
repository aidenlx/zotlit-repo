import type { WholeSource } from "#worker/attachment-file/source.ts";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Redacted, Schema } from "effect";
import { createHash, randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";

import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import {
  bodyCases,
  bodyAnswer,
  rangeAnswers,
} from "@zotlit/plugin-kernel/__fixtures__/range-answers.ts";

import type { DavStandOptions } from "./__fixtures__/webdav-stand.ts";
import { davStand, propXml } from "./__fixtures__/webdav-stand.ts";
import type { ZipEntryInput } from "./__fixtures__/zip.ts";
import { zipOf } from "./__fixtures__/zip.ts";
import { writeWholeFile } from "./keep.ts";
import { watchFile } from "./stored-source.ts";
import type { WebDavAccess, WebDavAttachment, WebDavRoot } from "./webdav.ts";
import {
  INFLATE_STEP_BYTES,
  makeWebDav,
  propOf,
  WEBDAV_FILE_LIMIT,
  WEBDAV_RANGE_BYTES,
  webDavAddressOf,
} from "./webdav.ts";
import { WHOLE_FILE_LIMIT } from "./zotero-storage.ts";

import { memoryStoreFolder } from "#__fixtures__/memory-store-folder.ts";
import { makeFileStore } from "#worker/attachment-file/file-store.ts";
import {
  Md5,
  SourceReadFailed,
  WHOLE_PIECE_BYTES,
} from "#worker/attachment-file/source.ts";

const KEY = "WEBDAV23";
const RANGE = 256 * 1024;
const md5Of = (bytes: Uint8Array) =>
  Schema.decodeSync(Md5)(createHash("md5").update(bytes).digest("hex"));
/** A PDF of about 1 MB that DEFLATE barely shrinks, so each method reads several ranges. */
const PDF = Uint8Array.from([
  ...new TextEncoder().encode("%PDF-1.7 a file on a WebDAV server\n"),
  ...randomBytes(1_000_000),
]);

function standWith(
  entries: readonly ZipEntryInput[],
  options: DavStandOptions & { readonly prop?: Uint8Array | null } = {},
  rangeBytes = RANGE,
) {
  const stand = davStand(options);
  const zip = zipOf(entries);
  stand.files.set(`${KEY}.zip`, zip);
  if (options.prop !== null)
    stand.files.set(
      `${KEY}.prop`,
      options.prop ?? propXml(md5Of(entries[0]!.bytes)),
    );
  const access: WebDavAccess = {
    root: stand.root as WebDavRoot,
    user: Redacted.make(options.user ?? "reader"),
    password: Redacted.make(options.password ?? "s3cret pass"),
  };
  return {
    stand,
    zip,
    access,
    dav: makeWebDav(requestUrlHttpClient(stand.send), rangeBytes),
  };
}

const attachment = (
  bytes: Uint8Array,
  overrides: Partial<WebDavAttachment> = {},
): WebDavAttachment => ({
  key: KEY,
  linkMode: 0,
  file: { md5: md5Of(bytes), size: null },
  name: "Paper 2020.pdf",
  ...overrides,
});

const downloaded = (source: WholeSource) =>
  Effect.gen(function* () {
    const pieces: number[] = [];
    const file = new Uint8Array(source.size);
    let at = 0;
    yield* source.download((bytes) =>
      Effect.sync(() => {
        file.set(bytes, at);
        at += bytes.byteLength;
        pieces.push(bytes.byteLength);
      }),
    );
    return { file, pieces };
  });

const located = (stand: ReturnType<typeof standWith>, of: WebDavAttachment) =>
  Effect.flatMap(stand.dav.locate(stand.access, of), (answer) =>
    answer.kind === "file"
      ? Effect.succeed(answer.source)
      : Effect.fail(
          SourceReadFailed.make({
            reason: "failed",
            message: `unavailable: ${answer.reason.kind}`,
          }),
        ),
  );

const reasonOf = (stand: ReturnType<typeof standWith>, of: WebDavAttachment) =>
  Effect.map(stand.dav.locate(stand.access, of), (answer) =>
    answer.kind === "unavailable" ? answer.reason : "file",
  );

const shape = (requests: ReturnType<typeof davStand>["requests"]) =>
  requests.map(
    ({ method, path, range }) =>
      `${method} ${path}${range === null ? "" : ` ${range}`}`,
  );

describe("webDavAddressOf", () => {
  it("reads an address as Zotero does, with one zotero/ at its end, and tells why it refuses one", () => {
    expect(
      [
        "https://dav.example.org/dav",
        "  https://dav.example.org/dav/  ",
        "https://dav.example.org/dav/zotero",
        "https://dav.example.org/dav/zotero/",
        "http://nas.local:5005",
        "HTTPS://Dav.Example.org:443/a%20b",
        "dav.example.org/dav",
        "ftp://dav.example.org",
        "https://reader:pw@dav.example.org/dav",
        "https://dav.example.org/dav?x=1",
        "https://dav.example.org/dav#top",
        "",
      ].map((entered) => webDavAddressOf(entered)),
    ).toEqual([
      {
        kind: "root",
        root: "https://dav.example.org/dav/zotero/",
        clearText: false,
      },
      {
        kind: "root",
        root: "https://dav.example.org/dav/zotero/",
        clearText: false,
      },
      {
        kind: "root",
        root: "https://dav.example.org/dav/zotero/",
        clearText: false,
      },
      {
        kind: "root",
        root: "https://dav.example.org/dav/zotero/",
        clearText: false,
      },
      { kind: "root", root: "http://nas.local:5005/zotero/", clearText: true },
      {
        kind: "root",
        root: "https://dav.example.org/a%20b/zotero/",
        clearText: false,
      },
      { kind: "not-absolute" },
      { kind: "not-absolute" },
      { kind: "credentials" },
      { kind: "malformed" },
      { kind: "malformed" },
      { kind: "empty" },
    ]);
  });
});

describe("propOf", () => {
  it("reads the md5 and mtime that Zotero writes, an old .prop of seconds, and nothing else", () => {
    const md5 = md5Of(PDF);
    expect([
      propOf(new TextDecoder().decode(propXml(md5, 1_765_400_000_123))),
      propOf(
        `<properties version="1"><mtime>12</mtime><hash>${md5.toUpperCase()}</hash></properties>`,
      ),
      propOf("1765400000"),
      propOf("<properties/>"),
    ]).toEqual([
      { md5, mtime: 1_765_400_000_123 },
      { md5, mtime: 12 },
      { md5: null, mtime: 1_765_400_000_000 },
      null,
    ]);
  });
});

describe("makeWebDav", () => {
  it.effect(
    "reads a STORE and a DEFLATE ZIP in ranges, each request under the root with the user's Basic credentials",
    () =>
      Effect.gen(function* () {
        for (const method of [0, 8]) {
          const stand = standWith([{ bytes: PDF, method }]);
          const source = yield* located(stand, attachment(PDF));
          const { file, pieces } = yield* downloaded(source);
          const { requests } = stand.stand;
          const zipSize = stand.zip.length;
          expect({
            size: source.size,
            md5: source.md5,
            same: Buffer.from(file).equals(Buffer.from(PDF)),
            pieces: pieces.every((piece) => piece <= WHOLE_PIECE_BYTES),
            requests: shape(requests).slice(0, 3),
            signedIn: requests.every(({ signedIn }) => signedIn),
            largest: Math.max(...requests.map(({ bytes }) => bytes)) <= RANGE,
            gets: requests.filter(({ method: m }) => m === "GET").length,
          }).toEqual({
            size: PDF.length,
            md5: md5Of(PDF),
            same: true,
            pieces: true,
            requests: [
              `GET ${KEY}.prop bytes=0-4095`,
              `HEAD ${KEY}.zip`,
              `GET ${KEY}.zip bytes=${zipSize - RANGE}-${zipSize - 1}`,
            ],
            signedIn: true,
            largest: true,
            gets: 2 + Math.ceil((zipSize - RANGE) / RANGE),
          });
        }
      }),
  );

  it.effect(
    "signs in with a user name and a password outside ASCII as their UTF-8 bytes in Base64, as Zotero does",
    () =>
      Effect.gen(function* () {
        const stand = standWith([{ bytes: PDF, method: 0 }], {
          user: "Jürgen Müller",
          password: "pässwörd: 密码 🔑",
        });
        yield* located(stand, attachment(PDF));
        expect(stand.stand.requests.map(({ signedIn }) => signedIn)).toEqual([
          true,
          true,
          true,
        ]);
      }),
  );

  it.effect(
    "reads a file whose md5 begins with zero bytes as the file the library names",
    () =>
      Effect.gen(function* () {
        const file = new TextEncoder().encode("%PDF-1.7 zero 1417");
        const stand = standWith([{ bytes: file, method: 0 }]);
        const source = yield* located(stand, attachment(file));
        const { file: read } = yield* downloaded(source);
        expect({
          md5: source.md5,
          same: Buffer.from(read).equals(file),
        }).toEqual({
          md5: "0006673e21f7e5d293dbc15d2c180192",
          same: true,
        });
      }),
  );

  it.effect("reads a ZIP of one range with one GET of it", () =>
    Effect.gen(function* () {
      const small = new TextEncoder().encode("%PDF-1.7 small");
      const one = standWith([{ bytes: small }]);
      const oneSource = yield* located(one, attachment(small));
      const { file } = yield* downloaded(oneSource);
      expect({
        file: new TextDecoder().decode(file),
        one: shape(one.stand.requests),
      }).toEqual({
        file: "%PDF-1.7 small",
        one: [
          `GET ${KEY}.prop bytes=0-4095`,
          `HEAD ${KEY}.zip`,
          `GET ${KEY}.zip bytes=0-${one.zip.length - 1}`,
        ],
      });
    }),
  );

  it.effect(
    "reads a server with no Range support in one GET up to 20 MiB, and over it answers no-range with no GET of the ZIP",
    () =>
      Effect.gen(function* () {
        const under = standWith([{ bytes: PDF, method: 8 }], { ranges: false });
        const underSource = yield* located(under, attachment(PDF));
        const { file } = yield* downloaded(underSource);
        const big = new Uint8Array(WHOLE_FILE_LIMIT + 1);
        const over = standWith([{ bytes: big }], { ranges: false });
        const reason = yield* reasonOf(over, attachment(big));
        expect({
          same: Buffer.from(file).equals(Buffer.from(PDF)),
          under: shape(under.stand.requests),
          reason,
          over: shape(over.stand.requests),
        }).toEqual({
          same: true,
          under: [
            `GET ${KEY}.prop bytes=0-4095`,
            `HEAD ${KEY}.zip`,
            `GET ${KEY}.zip`,
          ],
          reason: {
            kind: "no-range",
            size: over.zip.length,
            limit: WHOLE_FILE_LIMIT,
          },
          over: [`GET ${KEY}.prop bytes=0-4095`, `HEAD ${KEY}.zip`],
        });
      }),
  );

  it.effect(
    "takes Range support only from a 206 with its own Content-Range to the ranged GET of .prop, not from Accept-Ranges",
    () =>
      Effect.gen(function* () {
        const big = new Uint8Array(WHOLE_FILE_LIMIT + 1);
        const lying = { acceptRanges: true, ranges: false } as const;
        const over = standWith([{ bytes: big }], lying);
        const overReason = yield* reasonOf(over, attachment(big));
        const under = standWith([{ bytes: PDF, method: 8 }], lying);
        const { file } = yield* Effect.flatMap(
          located(under, attachment(PDF)),
          (source) => downloaded(source),
        );
        const otherRange = standWith([{ bytes: big }], {
          partial: ({ path, file: prop, start, end }) =>
            path.endsWith(".prop")
              ? {
                  contentRange: `bytes ${start}-${end}/${prop.length + 1}`,
                  body: prop.subarray(start, end + 1),
                }
              : null,
        });
        const otherReason = yield* reasonOf(otherRange, attachment(big));
        const noRange = {
          kind: "no-range",
          size: over.zip.length,
          limit: WHOLE_FILE_LIMIT,
        };
        expect({
          overReason,
          over: shape(over.stand.requests),
          same: Buffer.from(file).equals(Buffer.from(PDF)),
          under: shape(under.stand.requests),
          otherReason,
          other: shape(otherRange.stand.requests),
        }).toEqual({
          overReason: noRange,
          over: [`GET ${KEY}.prop bytes=0-4095`, `HEAD ${KEY}.zip`],
          same: true,
          under: [
            `GET ${KEY}.prop bytes=0-4095`,
            `HEAD ${KEY}.zip`,
            `GET ${KEY}.zip`,
          ],
          otherReason: noRange,
          other: [`GET ${KEY}.prop bytes=0-4095`, `HEAD ${KEY}.zip`],
        });
      }),
  );

  it.effect(
    "asks nothing of the server for a key that is not an item key",
    () =>
      Effect.gen(function* () {
        const stand = standWith([{ bytes: PDF }]);
        const keys = [
          "../WEBDA",
          "WEB/DAV2",
          "WE%2fDAV",
          "WEBDAV2?",
          "WEBDAV2#",
        ];
        const reasons = yield* Effect.forEach(
          keys,
          (key) => reasonOf(stand, attachment(PDF, { key })),
          { concurrency: 1 },
        );
        expect({ reasons, requests: stand.stand.requests.length }).toEqual({
          reasons: keys.map(() => ({ kind: "not-in-source" })),
          requests: 0,
        });
      }),
  );

  it.effect.each(bodyCases)(
    "publishes only a verified WebDAV file for %s replies",
    (mode) =>
      Effect.gen(function* () {
        const bytes = PDF.slice(0, 16384);
        const stand = standWith(
          [{ bytes }],
          {
            partial: ({ path, file, start, end }) => {
              if (!path.endsWith(".zip") || start !== 4096) return null;
              const answer = bodyAnswer(mode, file, { start, end: end + 1 });
              return {
                contentRange: answer.headers["content-range"],
                body: answer.body,
              };
            },
          },
          4096,
        );
        const source = yield* located(stand, attachment(bytes));
        const owner = {
          attachmentKey: KEY,
          itemKey: "WXYZ6789",
          name: "Paper.pdf",
        };
        const store = yield* makeFileStore(memoryStoreFolder());
        const kept = yield* Effect.exit(
          writeWholeFile({ store, source, owner }),
        );
        const valid = mode === "correct" || mode === "untagged";
        const stored = yield* store.read(source, 0, source.size);
        const presence = yield* store.open(source, owner);
        expect(Exit.isSuccess(kept)).toBe(valid);
        expect(stored).toEqual(valid ? Option.some(bytes) : Option.none());
        if (!valid) expect(presence).toEqual([]);
      }),
  );

  it.effect("accepts only the requested ZIP tail", () =>
    Effect.gen(function* () {
      const entry = { bytes: PDF.slice(0, 8192) };
      const size = zipOf([entry]).length;
      const length = 4096;
      for (const answer of rangeAnswers(size - length, size, size)) {
        const stand = standWith(
          [entry],
          {
            partial: ({ path, file }) =>
              path.endsWith(".zip")
                ? {
                    contentRange: answer.header,
                    body: file.slice(answer.from, answer.from + answer.length),
                  }
                : null,
          },
          length,
        );
        const result = yield* Effect.exit(
          located(stand, attachment(entry.bytes)),
        );
        expect(Exit.isSuccess(result), answer.header).toBe(answer.valid);
      }
    }),
  );

  it.effect.each([
    ["shifted", "range-end"],
    ["short", "range-end"],
    ["surplus", "range-end"],
    ["wrong total", "size"],
    ["inflated short", "size"],
    ["inflated long", "size"],
    ["replacement", "digest"],
    ["unreadable", null],
  ] as const)(
    "reports a %s WebDAV entry before publishing it",
    ([fault, reason]) =>
      Effect.gen(function* () {
        const pdf = PDF.slice(0, 4096);
        const bytes =
          fault === "inflated short"
            ? pdf.slice(1)
            : fault === "inflated long"
              ? PDF.slice(0, 4097)
              : pdf.slice();
        if (fault === "replacement") bytes[0] = 0;
        const size = pdf.length;
        const stand = standWith(
          [
            {
              bytes,
              method: fault.startsWith("inflated") ? 8 : 0,
              centralSizes: { size },
              localSizes: { size },
            },
          ],
          {
            prop: propXml(md5Of(pdf)),
            partial: ({ file, start, end, path }) => {
              if (!path.endsWith(".zip") || start !== 512) return null;
              if (fault === "unreadable") throw new Error("Disconnected");
              const from = fault === "shifted" ? start - 1 : start;
              const total = file.length + Number(fault === "wrong total");
              const stop =
                end +
                1 +
                Number(fault === "surplus") -
                Number(fault === "short");
              return {
                contentRange: `bytes ${from}-${end}/${total}`,
                body: file.slice(start, stop),
              };
            },
          },
          512,
        );
        const source = yield* located(stand, attachment(pdf));
        const store = yield* makeFileStore(memoryStoreFolder());
        const owner = {
          attachmentKey: KEY,
          itemKey: "WXYZ6789",
          name: "paper.pdf",
        };
        const checks: unknown[] = [];
        store.invalidations.add((_, check) => checks.push(check));
        let closed = 0;
        watchFile(store, source)(() => closed++);
        watchFile(store, source)(() => closed++);
        yield* Effect.flip(writeWholeFile({ store, source, owner }));
        expect(checks).toEqual([
          reason ? { _tag: "Rejected", reason } : { _tag: "Unknown" },
        ]);
        expect(closed).toBe(2);
        const holdings = yield* store.holdings;
        expect(holdings).toEqual([]);
      }),
  );

  it.effect(
    "fails a 206 that names another range than the one asked for, or holds another length",
    () =>
      Effect.gen(function* () {
        const failure = (options: DavStandOptions) =>
          Effect.flip(
            located(standWith([{ bytes: PDF }], options), attachment(PDF)),
          ).pipe(Effect.map(({ reason, message }) => ({ reason, message })));
        const zip = (
          answer: (asked: {
            readonly file: Uint8Array;
            readonly start: number;
            readonly end: number;
          }) => { readonly contentRange: string; readonly body: Uint8Array },
        ): DavStandOptions => ({
          partial: ({ path, ...asked }) =>
            path.endsWith(".zip") ? answer(asked) : null,
        });
        expect({
          otherRange: yield* failure(
            zip(({ file, start, end }) => ({
              contentRange: `bytes ${start - 1}-${end - 1}/${file.length}`,
              body: file.subarray(start - 1, end),
            })),
          ),
          shorter: yield* failure(
            zip(({ file, start, end }) => ({
              contentRange: `bytes ${start}-${end}/${file.length}`,
              body: file.subarray(start, end),
            })),
          ),
        }).toEqual({
          otherRange: {
            reason: "failed",
            message:
              "The WebDAV server answered another range than the one asked for",
          },
          shorter: {
            reason: "failed",
            message: "The WebDAV server sent another length than its range",
          },
        });
      }),
  );

  it.effect(
    "holds a small multiple of the range at once for a file of four ranges, and asks no request for more than the range",
    () =>
      Effect.gen(function* () {
        const big = new Uint8Array(randomBytes(4 * WEBDAV_RANGE_BYTES));
        const of = attachment(big);
        const prop = propXml(md5Of(big));
        for (const method of [0, 8]) {
          const stand = standWith(
            [
              {
                bytes: big,
                method,
                ...(method === 8 && {
                  data: deflateRawSync(big, { level: 0 }),
                }),
              },
            ],
            { prop },
            WEBDAV_RANGE_BYTES,
          );
          let fetched = 0;
          let written = 0;
          let most = 0;
          stand.stand.onRequest(({ bytes }) => {
            fetched += bytes;
            most = Math.max(most, fetched - written);
          });
          const source = yield* located(stand, of);
          const hash = createHash("md5");
          yield* source.download((bytes) =>
            Effect.sync(() => {
              hash.update(bytes);
              written += bytes.byteLength;
              most = Math.max(most, fetched - written);
            }),
          );
          const asked = stand.stand.requests
            .filter(({ method: m }) => m === "GET")
            .map(({ range }) => {
              const [start = 0, end = 0] = (range ?? "bytes=0-0")
                .slice(6)
                .split("-")
                .map(Number);
              return end - start + 1;
            });
          expect({
            md5: hash.digest("hex"),
            largest: Math.max(...asked),
            whole: stand.stand.requests.some(
              ({ method: m, range }) => m === "GET" && range === null,
            ),
            bounded:
              most <=
              3 * WEBDAV_RANGE_BYTES + WHOLE_PIECE_BYTES + INFLATE_STEP_BYTES,
          }).toEqual({
            md5: of.file?.md5,
            largest: WEBDAV_RANGE_BYTES,
            whole: false,
            bounded: true,
          });
        }
      }),
    30_000,
  );

  it.effect("answers each reason of the server with no download", () =>
    Effect.gen(function* () {
      const of = attachment(PDF);
      const reason = (
        options: DavStandOptions,
        entries: readonly ZipEntryInput[] = [{ bytes: PDF }],
      ) => reasonOf(standWith(entries, options), of);
      const wrong = standWith([{ bytes: PDF }]);
      const wrongAccess = { ...wrong.access, password: Redacted.make("other") };
      const noProp = standWith([{ bytes: PDF }], { prop: null });
      const noZip = davStand();
      noZip.files.set(`${KEY}.prop`, propXml(md5Of(PDF)));
      const noZipAccess: WebDavAccess = {
        ...wrong.access,
        root: noZip.root as WebDavRoot,
      };
      const newer = standWith([{ bytes: PDF }], {
        prop: propXml(md5Of(new Uint8Array(3))),
      });
      expect({
        refused: yield* Effect.map(
          wrong.dav.locate(wrongAccess, of),
          (answer) => (answer.kind === "unavailable" ? answer.reason : null),
        ),
        forbidden: yield* reason({ status: 403 }),
        digest: yield* Effect.map(
          standWith([{ bytes: PDF }], {
            challenge: 'Digest realm="dav", nonce="abc", qop="auth"',
          }).dav.locate(wrongAccess, of),
          (answer) => (answer.kind === "unavailable" ? answer.reason : null),
        ),
        noProp: yield* reasonOf(noProp, of),
        noZip: yield* Effect.map(
          makeWebDav(requestUrlHttpClient(noZip.send), RANGE).locate(
            noZipAccess,
            of,
          ),
          (answer) => (answer.kind === "unavailable" ? answer.reason : null),
        ),
        offline: yield* reason({ offline: true }),
        noLength: yield* reason({ noLength: true }),
        newer: yield* reasonOf(newer, of),
        newerRequests: shape(newer.stand.requests),
        several: yield* reason({}, [
          { bytes: PDF },
          { bytes: PDF, name: "index.html" },
        ]),
        encrypted: yield* reason({}, [{ bytes: PDF, flags: 0x1 }]),
        linked: yield* reasonOf(
          standWith([{ bytes: PDF }]),
          attachment(PDF, { linkMode: 2 }),
        ),
        noMd5: yield* reasonOf(
          standWith([{ bytes: PDF }]),
          attachment(PDF, { file: null }),
        ),
        otherSize: yield* reasonOf(
          standWith([{ bytes: PDF }]),
          attachment(PDF, { file: { md5: md5Of(PDF), size: 5 } }),
        ),
      }).toEqual({
        refused: { kind: "webdav-refused" },
        forbidden: { kind: "webdav-refused" },
        digest: { kind: "webdav-digest" },
        noProp: { kind: "not-in-source" },
        noZip: { kind: "not-in-source" },
        offline: { kind: "offline" },
        noLength: {
          kind: "over-size-limit",
          size: null,
          limit: WHOLE_FILE_LIMIT,
        },
        newer: { kind: "file-changed" },
        newerRequests: [`GET ${KEY}.prop bytes=0-4095`, `HEAD ${KEY}.zip`],
        several: { kind: "several-files" },
        encrypted: { kind: "unreadable-zip" },
        linked: { kind: "not-in-source" },
        noMd5: { kind: "not-in-source" },
        otherSize: { kind: "file-changed" },
      });
    }),
  );

  it.effect(
    "stops an entry that inflates past its stated size, and a file whose md5 differs, before the last piece",
    () =>
      Effect.gen(function* () {
        const zeros = new Uint8Array(8 * 1024 * 1024);
        const bomb = standWith([
          {
            bytes: zeros.subarray(0, 1000),
            method: 8,
            data: deflateRawSync(zeros),
            centralSizes: { size: 1000 },
            localSizes: { size: 1000 },
          },
        ]);
        const bombSource = yield* located(
          bomb,
          attachment(zeros.subarray(0, 1000)),
        );
        const bombWritten: number[] = [];
        const bombExit = yield* Effect.exit(
          bombSource.download((bytes) =>
            Effect.sync(() => bombWritten.push(bytes.byteLength)),
          ),
        );
        const other = new Uint8Array(PDF);
        other[0] = 0;
        const changed = standWith([{ bytes: other }], {
          prop: propXml(md5Of(PDF)),
        });
        const changedSource = yield* located(changed, attachment(PDF));
        const changedWritten: number[] = [];
        const changedExit = yield* Effect.exit(
          changedSource.download((bytes) =>
            Effect.sync(() => changedWritten.push(bytes.byteLength)),
          ),
        );
        const reasonOfExit = (exit: Exit.Exit<void, { reason: string }>) =>
          Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;
        expect({
          bomb: (reasonOfExit(bombExit) as { reason: string } | null)?.reason,
          bombWritten,
          changed: (reasonOfExit(changedExit) as { reason: string } | null)
            ?.reason,
          changedWritten:
            changedWritten.reduce((sum, n) => sum + n, 0) < PDF.length,
        }).toEqual({
          bomb: "unreadable",
          bombWritten: [],
          changed: "changed",
          changedWritten: true,
        });
      }),
  );

  it.effect(
    "refuses a file over the store's limit by the size its directory states",
    () =>
      Effect.gen(function* () {
        const stand = standWith([
          {
            bytes: PDF,
            method: 8,
            centralSizes: { size: WEBDAV_FILE_LIMIT + 1 },
            localSizes: { size: WEBDAV_FILE_LIMIT + 1 },
          },
        ]);
        const reason = yield* reasonOf(stand, attachment(PDF));
        expect(reason).toEqual({
          kind: "over-size-limit",
          size: WEBDAV_FILE_LIMIT + 1,
          limit: WEBDAV_FILE_LIMIT,
        });
      }),
  );

  it.effect(
    "puts neither the address, the user name nor the password in a log, an error or an answer",
    () =>
      Effect.gen(function* () {
        const token = () => randomBytes(8).toString("hex");
        const host = `h${token()}.example`;
        const user = `u${token()}`;
        const password = `p${token()}`;
        using logs = captureLogRecords();
        const exits: unknown[] = [];
        for (const options of [
          {},
          { status: 500 },
          { offline: true },
          { status: 403 },
        ] as const) {
          const stand = standWith([{ bytes: PDF, method: 8 }], {
            ...options,
            root: `https://${host}/dav/zotero/`,
            user,
            password,
          });
          const exit = yield* Effect.exit(
            Effect.gen(function* () {
              const answer = yield* stand.dav.locate(
                stand.access,
                attachment(PDF),
              );
              if (answer.kind === "file") yield* downloaded(answer.source);
              return answer.kind;
            }),
          );
          exits.push(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : exit);
        }
        const told = JSON.stringify([
          exits,
          logs.records.map(({ text, properties }) => [text, properties]),
        ]);
        expect({
          origin: told.includes(host),
          user: told.includes(user),
          password: told.includes(password),
          basic: told.includes(btoa(`${user}:${password}`)),
        }).toEqual({
          origin: false,
          user: false,
          password: false,
          basic: false,
        });
      }),
  );
});
