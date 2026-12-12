import {
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { CheckedBuild, Manifest } from "./store.ts";
import {
  buildDigest,
  checkBuild,
  fetchBuild,
  PLACEHOLDER_COMMIT,
  tar,
  withSums,
} from "./store.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const SEED = 20_261_212;
const SIZE_LIMIT_BYTES = 64 * 1024 * 1024;

const encoder = new TextEncoder();
const MANIFEST: Manifest = {
  mainModule: "worker.mjs",
  modules: [
    { name: "worker.mjs", type: "esm" },
    { name: "sqlite-engine.wasm", type: "wasm" },
    { name: "i_i.wasm", type: "wasm" },
  ],
  compatibilityDate: "2026-12-01",
  compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
  durableObject: { exportName: "Replica", storage: "sqlite" },
};
const script = (commit: string) =>
  encoder.encode(
    `var BUILD = {\n\t"commit": "${commit}"\n};\nexport class Replica {}\n`,
  );
const EVIL_SCRIPT = encoder.encode("globalThis.evil = 1;\n");
const LICENSE = encoder.encode("GNU AFFERO GENERAL PUBLIC LICENSE\n");

const placeholderBuild = new Map<string, Uint8Array>([
  ["worker.mjs", script(PLACEHOLDER_COMMIT)],
  [
    "sqlite-engine.wasm",
    Uint8Array.from({ length: 1300 }, (_, at) => (at * 37) % 251),
  ],
  ["i_i.wasm", Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0)],
  ["manifest.json", encoder.encode(`${JSON.stringify(MANIFEST, null, 2)}\n`)],
  ["LICENSE", LICENSE],
  ["NOTICE", encoder.encode("ZotLit\n")],
  ["NOTICE.sqlite-engine", encoder.encode("SQLite is in the public domain.\n")],
  ["REVISION", encoder.encode(`${PLACEHOLDER_COMMIT}\n`)],
]);
const DIGEST = buildDigest(placeholderBuild);

const filesAt = (commit: string, revision = `${commit}\n`) =>
  new Map([
    ...placeholderBuild,
    ["worker.mjs", script(commit)],
    ["REVISION", encoder.encode(revision)],
    ["BUILD_DIGEST", encoder.encode(`${DIGEST}\n`)],
  ]);
const packed = (files: ReadonlyMap<string, Uint8Array>) =>
  Buffer.from(tar(withSums(files)));
const GOOD = packed(filesAt(COMMIT));
const END = Buffer.alloc(1024);

function entry(
  name: string,
  data: Uint8Array,
  fields: Readonly<Record<number, string>> = {},
): Buffer {
  const block = Buffer.from(tar(new Map([[name, data]]))).subarray(0, -1024);
  for (const [offset, value] of Object.entries(fields))
    block.write(value, Number(offset), "latin1");
  block.write(" ".repeat(8), 148, "latin1");
  const sum = block.subarray(0, 512).reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return block;
}

const entries = (
  files: ReadonlyMap<string, Uint8Array>,
  change: (name: string, data: Uint8Array) => Buffer = entry,
) => [...withSums(files)].map(([name, data]) => change(name, data));

const withLicense = (license: Buffer) =>
  Buffer.concat([
    ...entries(filesAt(COMMIT), (name, data) =>
      name === "LICENSE" ? license : entry(name, data),
    ),
    END,
  ]);

const withSumsText = (change: (text: string) => string) =>
  Buffer.from(
    tar(
      new Map(
        [...withSums(filesAt(COMMIT))].map(([name, data]) => [
          name,
          name === "SHA256SUMS"
            ? encoder.encode(change(Buffer.from(data).toString()))
            : data,
        ]),
      ),
    ),
  );

const resummed = (changes: Iterable<readonly [string, Uint8Array]>) =>
  packed(new Map([...filesAt(COMMIT), ...changes]));

const check = (archive: Uint8Array, digest = DIGEST) =>
  checkBuild(gzipSync(archive), digest);

const contents = (files: ReadonlyMap<string, Uint8Array>) =>
  Object.fromEntries(
    [...files].map(([name, data]) => [
      name,
      Buffer.from(data).toString("base64"),
    ]),
  );

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

describe("the check of the consumer", () => {
  test("takes the tar that pack.ts writes and gives its files", () => {
    const build = check(GOOD);
    expect(build.revision).toBe(COMMIT);
    expect(build.manifest).toEqual(MANIFEST);
    expect(contents(build.files)).toEqual(contents(withSums(filesAt(COMMIT))));
  });

  test("takes another commit of 40 hex characters in REVISION and the main module: only the attestation shows the commit", () => {
    expect(check(packed(filesAt(OTHER_COMMIT))).revision).toBe(OTHER_COMMIT);
  });

  test.each([
    ["a FIFO", "", { 156: "6" }],
    ["a symbolic link", "", { 156: "2", 157: "/etc/passwd" }],
    ["a hard link", "", { 156: "1", 157: "NOTICE" }],
    [
      "a character device",
      "",
      { 156: "3", 329: "0000001\0", 337: "0000005\0" },
    ],
    ["a block device", "", { 156: "4" }],
    ["a folder", "", { 156: "5" }],
    ["a PAX header", "27 path=../escape/worker.mjs\n", { 156: "x" }],
    ["a GNU long name header", "worker.mjs\0", { 156: "L" }],
    ["a regular file in a GNU header", "", { 257: "ustar  \0" }],
    ["a regular file of type NUL", "", { 156: "\0" }],
  ])("refuses %s", (_, data, fields) => {
    expect(() =>
      check(withLicense(entry("LICENSE", encoder.encode(data), fields))),
    ).toThrow(/not a regular file in a plain ustar header/);
  });

  test.each([
    "./LICENSE",
    "../LICENSE",
    "/tmp/LICENSE",
    "folder/LICENSE",
    "..",
    ".LICENSE",
    "LICENSE\0.txt",
    "",
  ])("refuses the name %j", (name) => {
    expect(() => check(withLicense(entry(name, LICENSE)))).toThrow(
      /holds the name/,
    );
  });

  test.each([
    [
      "a changed worker.mjs after the good one",
      [...entries(filesAt(COMMIT)), entry("worker.mjs", EVIL_SCRIPT)],
    ],
    [
      "a changed worker.mjs before the good one",
      [entry("worker.mjs", EVIL_SCRIPT), ...entries(filesAt(COMMIT))],
    ],
  ])("refuses two entries with one name: %s", (_, parts) => {
    expect(() => check(Buffer.concat([...parts, END]))).toThrow(
      /worker\.mjs two times/,
    );
  });

  test.each([
    ["the size of 8 GiB", "77777777777\0"],
    ["a size in base 256", `\x80${"\0".repeat(10)}\x01`],
  ])("refuses an entry with %s, larger than the archive", (_, size) => {
    expect(() =>
      check(withLicense(entry("LICENSE", LICENSE, { 124: size }))),
    ).toThrow(/LICENSE has the size/);
  });

  test.each([
    [
      "another tar after the end",
      Buffer.concat([GOOD, packed(new Map([["worker.mjs", EVIL_SCRIPT]]))]),
    ],
    [
      "the zeros of a record of 10240 B",
      Buffer.concat([GOOD, Buffer.alloc(10_240 - (GOOD.length % 10_240))]),
    ],
    ["one end block", GOOD.subarray(0, -512)],
    ["no end blocks", GOOD.subarray(0, -1024)],
  ])("refuses an archive with %s", (_, archive) => {
    expect(() => check(archive)).toThrow(
      /end-of-archive blocks|two zero blocks/,
    );
  });

  test("refuses a gzip file that unpacks to more than 64 MiB", () => {
    expect(() =>
      checkBuild(
        gzipSync(Buffer.alloc(SIZE_LIMIT_BYTES + 1), { level: 1 }),
        DIGEST,
      ),
    ).toThrow(`a tar of at most ${SIZE_LIMIT_BYTES} B`);
  });

  test.each([
    [
      "another order of the entries",
      Buffer.concat([...entries(filesAt(COMMIT)).toReversed(), END]),
    ],
    [
      "another time in a header",
      withLicense(entry("LICENSE", LICENSE, { 136: "15000000000\0" })),
    ],
    [
      "another mode in a header",
      withLicense(entry("LICENSE", LICENSE, { 100: "0000755\0" })),
    ],
    [
      "a byte that is not zero in the padding",
      withLicense(
        Buffer.concat([
          entry("LICENSE", LICENSE).subarray(0, -1),
          Buffer.of(1),
        ]),
      ),
    ],
    [
      "SHA256SUMS with a line twice",
      withSumsText((text) => `${text.slice(0, text.indexOf("\n") + 1)}${text}`),
    ],
    [
      "SHA256SUMS with text after a name",
      withSumsText((text) => text.replace("  LICENSE\n", "  LICENSE  other\n")),
    ],
    ["no SHA256SUMS", Buffer.from(tar(filesAt(COMMIT)))],
  ])("refuses %s", (_, archive) => {
    expect(() => check(archive)).toThrow(/not the tar that pack\.ts writes/);
  });

  test.each([
    ["another digest", `${"0".repeat(64)}\n`],
    ["spaces around the digest", ` ${DIGEST} \n`],
    ["no line end", DIGEST],
  ])("refuses a BUILD_DIGEST with %s, with rewritten sums", (_, text) => {
    expect(() =>
      check(resummed([["BUILD_DIGEST", encoder.encode(text)]])),
    ).toThrow(/The build has the build digest/);
  });

  test("refuses a build of another digest than the asked one", () => {
    expect(() => check(GOOD, "1".repeat(64))).toThrow(
      /The build has the build digest/,
    );
  });

  test.each([
    ["no line end", COMMIT],
    ["CR LF", `${COMMIT}\r\n`],
    ["two line ends", `${COMMIT}\n\n`],
    ["a byte order mark", `\u{feff}${COMMIT}\n`],
    ["a NUL after the line end", `${COMMIT}\n\0`],
  ])("refuses REVISION with %s, with rewritten sums", (_, revision) => {
    expect(() => check(packed(filesAt(COMMIT, revision)))).toThrow(
      /REVISION holds .*, which is not a commit/,
    );
  });

  test.each([
    [
      "code in the place of the commit",
      `${COMMIT}", "commit": (globalThis.injected = "ran"), "x": "`,
    ],
    ["an upper-case commit", COMMIT.toUpperCase()],
    ["39 characters", COMMIT.slice(0, 39)],
    ["41 characters", `${COMMIT}0`],
    ["a space inside", `${COMMIT.slice(0, 20)} ${COMMIT.slice(21)}`],
    ["a line end inside", `${COMMIT.slice(0, 20)}\n${COMMIT.slice(21)}`],
    ["an empty text", ""],
  ])(
    "refuses %s as the commit in REVISION and worker.mjs, with rewritten sums",
    (_, commit) => {
      expect(() =>
        check(packed(filesAt(commit, commit === "" ? "" : `${commit}\n`))),
      ).toThrow(/REVISION holds .*, which is not a commit/);
    },
  );

  test.each([
    [
      "twice",
      [
        [
          "worker.mjs",
          encoder.encode(
            `${new TextDecoder().decode(script(COMMIT))}// ${COMMIT}\n`,
          ),
        ],
      ],
    ],
    ["not", [["REVISION", encoder.encode(`${OTHER_COMMIT}\n`)]]],
  ] as const)(
    "refuses a main module that holds the commit of REVISION %s",
    (_, changes) => {
      expect(() => check(resummed(changes))).toThrow(
        /must hold the commit .* in one place/,
      );
    },
  );

  test.each([
    [
      "another worker.mjs",
      [["worker.mjs", Buffer.concat([script(COMMIT), EVIL_SCRIPT])]],
    ],
    [
      "one changed byte of sqlite-engine.wasm",
      [
        [
          "sqlite-engine.wasm",
          placeholderBuild
            .get("sqlite-engine.wasm")!
            .map((byte, at) => (at === 0 ? byte ^ 1 : byte)),
        ],
      ],
    ],
    [
      "the commit also in LICENSE",
      [["LICENSE", encoder.encode(`${COMMIT}\n`)]],
    ],
    ["another file", [["extra.mjs", encoder.encode("export {};\n")]]],
    [
      "another main module in the manifest",
      [
        [
          "manifest.json",
          encoder.encode(
            JSON.stringify({ ...MANIFEST, mainModule: "REVISION" }),
          ),
        ],
      ],
    ],
  ] as const)(
    "refuses %s, with rewritten sums and the asked digest",
    (_, changes) => {
      expect(() => check(resummed(changes))).toThrow(
        /content of the build gives the build digest/,
      );
    },
  );

  test("refuses each change of one byte of the tar, or gives the build with another commit of 40 hex characters", () => {
    const random = seeded(SEED);
    let refused = 0;
    for (let at = 0; at < GOOD.length; at += 1) {
      const changed = Buffer.from(GOOD);
      changed[at] = (GOOD[at]! + 1 + Math.floor(random() * 255)) % 256;
      let build: CheckedBuild;
      try {
        build = check(changed);
      } catch {
        refused += 1;
        continue;
      }
      expect(build.revision).toMatch(/^[0-9a-f]{40}$/u);
      expect(contents(build.files)).toEqual(
        contents(withSums(filesAt(build.revision))),
      );
    }
    expect({ positions: GOOD.length, refused }).toEqual({
      positions: GOOD.length,
      refused: GOOD.length,
    });
  });
});

describe("fetchBuild", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function withStore(body: BodyInit) {
    const work = mkdtempDisposableSync(join(tmpdir(), "cloud-replica-store-"));
    const bin = join(work.path, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    vi.stubGlobal("fetch", async () => new Response(body));
    mkdirSync(join(work.path, "out"));
    return {
      out: join(work.path, "out"),
      [Symbol.dispose]: () => work.remove(),
    };
  }

  test("writes each file of a checked build as a regular file", async () => {
    using store = withStore(gzipSync(GOOD));
    const build = await fetchBuild(DIGEST, join(store.out, "build"));
    expect(build.folder).toBe(join(store.out, "build"));
    expect(readdirSync(store.out)).toEqual(["build"]);
    const written = new Map(
      readdirSync(build.folder).map((name) => {
        expect(lstatSync(join(build.folder, name)).isFile()).toBe(true);
        return [name, readFileSync(join(build.folder, name))];
      }),
    );
    expect(contents(written)).toEqual(contents(withSums(filesAt(COMMIT))));
  });

  test("writes nothing when a check refuses the build", async () => {
    using store = withStore(
      gzipSync(withLicense(entry("LICENSE", new Uint8Array(), { 156: "6" }))),
    );
    await expect(fetchBuild(DIGEST, join(store.out, "build"))).rejects.toThrow(
      /not a regular file/,
    );
    expect(readdirSync(store.out)).toEqual([]);
  });

  test("stops reading a download of 80 MiB after 64 MiB", async () => {
    let pulled = 0;
    using store = withStore(
      new ReadableStream({
        pull(controller) {
          pulled += 1;
          if (pulled > 80) controller.close();
          else controller.enqueue(new Uint8Array(1024 * 1024));
        },
      }),
    );
    await expect(fetchBuild(DIGEST, join(store.out, "build"))).rejects.toThrow(
      `more than ${SIZE_LIMIT_BYTES} B`,
    );
    expect(pulled).toBeLessThan(70);
  });
});
