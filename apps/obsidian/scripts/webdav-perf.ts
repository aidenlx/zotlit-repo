import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { regex } from "@zotlit/config/regex";
import type { WebDavRoot } from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import {
  INFLATE_STEP_BYTES,
  makeWebDav,
} from "@zotlit/plugin-services/core/attachment-file/webdav.ts";
import {
  Md5,
  SourceReadFailed,
  WHOLE_PIECE_BYTES,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";

const MB = 1_000_000;
const MIB = 1024 * 1024;
const KEY = "PERF2345";
const RUNS = 3;
const RANGES = [2 * MIB, 4 * MIB, 8 * MIB];
const RANGE = regex("^bytes=(\\d+)-(\\d+)$", "u");
const FOLDER = "/dav/zotero/";
/** A password made for this run, so that no password in the repo opens a server. */
const PASSWORD = randomBytes(12).toString("base64url");
const AUTH = `Basic ${Buffer.from(`reader:${PASSWORD}`).toString("base64")}`;
const isMd5 = Schema.is(Md5);

const argv = await yargs(hideBin(process.argv))
  .usage(
    "$0 [file]\n$0 --serve <key> <file> [--no-range]\n\nMeasure the WebDAV source on this computer, or serve one attachment to a phone as Zotero leaves it on a WebDAV server.",
  )
  .command("$0 [file]", false, (command) =>
    command.positional("file", {
      describe:
        "a file of about 100 MB to measure; with --serve, the attachment's file",
      type: "string",
    }),
  )
  .option("serve", {
    describe:
      "serve the attachment of this key on this computer's network until stopped",
    type: "string",
  })
  .option("range", {
    describe:
      "answer Range requests; --no-range answers each with the whole file",
    type: "boolean",
    default: true,
  })
  .check(
    ({ serve, file }) =>
      serve === undefined ||
      file !== undefined ||
      "--serve needs the attachment's file",
  )
  .epilogue(
    [
      `Measure: seconds for each 100 MB that makeWebDav reads from a local WebDAV server (node:http, Basic, Range) into a file, with range sizes of ${RANGES.map((bytes) => bytes / MIB).join(", ")} MiB, ${RUNS} runs each, for a STORE and a DEFLATE ZIP of the same file. Then each stage alone on the same bytes: the requests, the inflate, the source with no network and no store (the inflate or copy and the md5), and the writes. With no file, it joins the test PDFs of refs/pdf.js-zotlit up to 100 MB.`,
      "Serve: <key> is the attachment's key and <file> its file (Zotero keeps it in ~/Zotero/storage/<key>/), so that its md5 is the one the library names.",
    ].join("\n\n"),
  )
  .strict()
  .version(false)
  .parse();
const path = typeof argv.file === "string" ? argv.file : undefined;

type Bytes = Uint8Array<ArrayBuffer>;

function fileOf(path: string | undefined): Bytes {
  if (path !== undefined) return new Uint8Array(readFileSync(path));
  const folder = join(
    import.meta.dirname,
    "../../../../refs/pdf.js-zotlit/test/pdfs",
  );
  const parts: Buffer[] = [];
  let size = 0;
  for (const name of readdirSync(folder).sort()) {
    if (!name.endsWith(".pdf")) continue;
    const part = readFileSync(join(folder, name));
    parts.push(part);
    size += part.length;
    if (size >= 100 * MB) break;
  }
  return new Uint8Array(Buffer.concat(parts).subarray(0, 100 * MB));
}

const NAME = Buffer.from("paper.pdf");

/** A ZIP of one entry, as Zotero writes it: sizes in the local header. */
function zipOf(file: Bytes, method: 0 | 8) {
  const data = method === 8 ? deflateRawSync(file, { level: 6 }) : file;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04_03_4b_50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(file.length, 22);
  local.writeUInt16LE(NAME.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02_01_4b_50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(file.length, 24);
  central.writeUInt16LE(NAME.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06_05_4b_50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + NAME.length, 12);
  end.writeUInt32LE(local.length + NAME.length + data.length, 16);
  const zip: Bytes = new Uint8Array(
    Buffer.concat([local, NAME, data, central, NAME, end]),
  );
  return {
    zip,
    data: zip.subarray(30 + NAME.length, 30 + NAME.length + data.length),
  };
}

function answerOf(
  files: ReadonlyMap<string, Bytes>,
  request: { path: string; method: string; range: string | undefined },
) {
  const file = files.get(request.path.slice(FOLDER.length));
  if (file === undefined) return { status: 404, headers: {}, body: null };
  const range = RANGE.exec(request.range ?? "");
  if (range === null)
    return {
      status: 200,
      headers: {
        "content-length": String(file.length),
        "accept-ranges": "bytes",
      },
      body: request.method === "HEAD" ? null : file,
    };
  const start = Number(range[1]);
  const end = Math.min(Number(range[2]), file.length - 1);
  return {
    status: 206,
    headers: {
      "content-length": String(end - start + 1),
      "content-range": `bytes ${start}-${end}/${file.length}`,
    },
    body: file.subarray(start, end + 1),
  };
}

async function serve(
  files: ReadonlyMap<string, Bytes>,
  { host = "127.0.0.1", ranges = true } = {},
) {
  const server = createServer((request, response) => {
    if (request.headers.authorization !== AUTH) {
      response.writeHead(401, { "www-authenticate": 'Basic realm="dav"' });
      response.end();
      return;
    }
    const { status, headers, body } = answerOf(files, {
      path: request.url ?? "",
      method: request.method ?? "GET",
      range: ranges ? request.headers.range : undefined,
    });
    response.writeHead(status, headers);
    response.end(body ?? undefined);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return { server, root: `http://127.0.0.1:${port}${FOLDER}`, port };
}

/** Node's fetch, each body read whole before the answer, as Obsidian's requestUrl does. */
const wholeBodies = Effect.map(HttpClient.HttpClient, (client) =>
  HttpClient.make((request) =>
    Effect.gen(function* () {
      const response = yield* client.execute(request);
      const body =
        request.method === "HEAD" ? null : yield* response.arrayBuffer;
      return HttpClientResponse.fromWeb(
        request,
        new Response(body, {
          status: response.status,
          headers: response.headers,
        }),
      );
    }),
  ),
);

const inMemory = (files: ReadonlyMap<string, Bytes>) =>
  HttpClient.make((request, url) =>
    Effect.sync(() => {
      const { status, headers, body } = answerOf(files, {
        path: url.pathname,
        method: request.method,
        range: request.headers["range"],
      });
      return HttpClientResponse.fromWeb(
        request,
        new Response(body === null ? null : body.slice(), { status, headers }),
      );
    }),
  );

const per100 = (ms: number, bytes: number) =>
  Number(((ms / 1000) * ((100 * MB) / bytes)).toFixed(3));
const seconds = (ms: number) => Number((ms / 1000).toFixed(3));

const readOnce = Effect.fnUntraced(function* (options: {
  readonly root: string;
  readonly expected: Md5;
  readonly rangeBytes: number;
  readonly client: HttpClient.HttpClient;
  readonly store: string | null;
}) {
  const dav = makeWebDav(options.client, options.rangeBytes);
  const { store } = options;
  const handle =
    store === null ? null : yield* Effect.promise(() => open(store, "w"));
  const started = performance.now();
  const answer = yield* dav.locate(
    {
      root: options.root as WebDavRoot,
      user: Redacted.make("reader"),
      password: Redacted.make(PASSWORD),
    },
    {
      key: KEY,
      linkMode: 0,
      file: { md5: options.expected, size: null },
      name: "paper.pdf",
    },
  );
  if (answer.kind !== "file")
    return yield* SourceReadFailed.make({
      reason: "failed",
      message: answer.reason.kind,
    });
  let offset = 0;
  yield* answer.source.download((bytes) =>
    handle === null
      ? Effect.void
      : Effect.promise(async () => {
          await handle.write(bytes, 0, bytes.length, offset);
          offset += bytes.length;
        }),
  );
  const total = performance.now() - started;
  if (handle !== null) yield* Effect.promise(() => handle.close());
  return total;
});

const stagesOf = Effect.fnUntraced(function* (options: {
  readonly root: string;
  readonly files: ReadonlyMap<string, Bytes>;
  readonly data: Bytes;
  readonly method: 0 | 8;
  readonly file: Bytes;
  readonly expected: Md5;
  readonly folder: string;
}) {
  const { root, files, data, method, file } = options;
  const client = yield* wholeBodies;
  const zip = files.get(`${KEY}.zip`)!;
  const requests = performance.now();
  for (let start = 0; start < zip.length; start += 4 * MIB)
    yield* client.get(`${root}${KEY}.zip`, {
      headers: {
        authorization: AUTH,
        range: `bytes=${start}-${Math.min(zip.length, start + 4 * MIB) - 1}`,
      },
    });
  const requestsMs = performance.now() - requests;
  const inflateMs =
    method === 0
      ? 0
      : yield* Effect.promise(async () => {
          const inflate = performance.now();
          const stream = new DecompressionStream("deflate-raw");
          const writer = stream.writable.getWriter();
          const reader = stream.readable.getReader();
          const drained = (async () => {
            for (;;) if ((await reader.read()).done) return;
          })();
          for (let at = 0; at < data.length; at += INFLATE_STEP_BYTES)
            await writer.write(data.subarray(at, at + INFLATE_STEP_BYTES));
          await writer.close();
          await drained;
          return performance.now() - inflate;
        });
  const source = yield* readOnce({
    root: `http://memory${FOLDER}`,
    expected: options.expected,
    rangeBytes: 4 * MIB,
    client: inMemory(files),
    store: null,
  });
  const writeMs = yield* Effect.promise(async () => {
    const handle = await open(join(options.folder, "stage.bin"), "w");
    const writes = performance.now();
    for (let at = 0; at < file.length; at += WHOLE_PIECE_BYTES)
      await handle.write(
        file.slice(at, at + WHOLE_PIECE_BYTES),
        0,
        undefined,
        at,
      );
    const spent = performance.now() - writes;
    await handle.close();
    return spent;
  });
  return {
    requests: seconds(requestsMs),
    inflate: seconds(inflateMs),
    sourceWithNoNetworkOrStore: seconds(source),
    writes: seconds(writeMs),
  };
});

const propOf = (hex: string) =>
  new Uint8Array(
    Buffer.from(
      `<properties version="1"><mtime>1</mtime><hash>${hex}</hash></properties>`,
    ),
  );

if (argv.serve !== undefined) {
  const key = argv.serve;
  process.stdout.write(
    "A throwaway server for a phone test on a trusted network: anyone on this network can read the file it serves while it runs, so serve only a test PDF and stop it after the test.\n",
  );
  const pdf = fileOf(path);
  const { zip } = zipOf(pdf, 8);
  const lan =
    Object.values(networkInterfaces())
      .flat()
      .find((face) => face?.family === "IPv4" && !face.internal)?.address ??
    "127.0.0.1";
  const { port } = await serve(
    new Map([
      [`${key}.zip`, zip],
      [`${key}.prop`, propOf(createHash("md5").update(pdf).digest("hex"))],
    ]),
    { host: "0.0.0.0", ranges: argv.range },
  );
  process.stdout.write(
    [
      `Serving ${key}: a PDF of ${pdf.length} B in a DEFLATE ZIP of ${zip.length} B.`,
      `WebDAV address: http://${lan}:${port}/dav`,
      "User name: reader",
      `Password: ${PASSWORD}`,
      "Stop with Ctrl-C.",
      "",
    ].join("\n"),
  );
  await new Promise(() => {});
}

const file = fileOf(path);
const hex = createHash("md5").update(file).digest("hex");
if (!isMd5(hex)) throw new Error("no md5");
const expected = hex;
const folder = await mkdtemp(join(tmpdir(), "webdav-perf-"));
const results: unknown[] = [];
try {
  for (const method of [0, 8] as const) {
    const { zip, data } = zipOf(file, method);
    const files = new Map<string, Bytes>([
      [`${KEY}.zip`, zip],
      [`${KEY}.prop`, propOf(hex)],
    ]);
    const { server, root } = await serve(files);
    const zipName = method === 0 ? "STORE" : "DEFLATE";
    try {
      const program = Effect.gen(function* () {
        const client = yield* wholeBodies;
        const store = join(folder, "store.bin");
        yield* readOnce({ root, expected, rangeBytes: 4 * MIB, client, store });
        for (const rangeBytes of RANGES) {
          const runs: number[] = [];
          for (let run = 0; run < RUNS; run++) {
            const ms = yield* readOnce({
              root,
              expected,
              rangeBytes,
              client,
              store,
            });
            runs.push(ms);
          }
          results.push({
            zip: zipName,
            zipBytes: zip.length,
            fileBytes: file.length,
            rangeMiB: rangeBytes / MIB,
            secondsPer100MB: runs.map((ms) => per100(ms, file.length)),
          });
        }
        const stagesSeconds = yield* stagesOf({
          root,
          files,
          data,
          method,
          file,
          expected,
          folder,
        });
        results.push({ zip: zipName, stagesSeconds });
      });
      await Effect.runPromise(
        program.pipe(Effect.provide(FetchHttpClient.layer)),
      );
    } finally {
      server.close();
    }
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
process.stdout.write(`${JSON.stringify(results, null, 1)}\n`);
