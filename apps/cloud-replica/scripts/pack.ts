#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { parseSync } from "vite";

import { bundledNotice } from "@zotlit/scripts/worker-notices";
import {
  checkBuild as checkTokenizerBuild,
  LIBRARIES_DIR,
  SQLITE_ENGINE,
} from "@zotlit/search-tokenizer/libraries.ts";
import { treeDigest } from "@zotlit/search-tokenizer/source-digest.ts";

import {
  APP,
  bundleWorker,
  COMPATIBILITY,
  headCommit,
  REPOSITORY,
} from "./bundle.ts";
import type { Manifest } from "./store.ts";
import { assetName } from "./store.ts";

export const PLACEHOLDER_COMMIT = "0".repeat(40);
const DURABLE_OBJECT_CLASS = "Replica";
const SCRIPT_LIMIT_BYTES = 5_000_000;
const CLOUDFLARE_GZIP_LIMIT_BYTES = 10 * 1024 * 1024;
const GZIP_OS_UNIX = 3;

export interface Packed {
  readonly file: string;
  readonly digest: string;
  readonly bytes: {
    readonly script: number;
    readonly wasm: Readonly<Record<string, number>>;
    readonly gzip: number;
  };
}

const encoder = new TextEncoder();

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function tar(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const blocks: Uint8Array[] = [];
  for (const [name, data] of files) {
    const header = new Uint8Array(512);
    const put = (offset: number, value: string) =>
      header.set(encoder.encode(value), offset);
    const octal = (offset: number, length: number, value: number) =>
      put(offset, `${value.toString(8).padStart(length - 1, "0")}\0`);
    put(0, name);
    octal(100, 8, 0o644);
    octal(108, 8, 0);
    octal(116, 8, 0);
    octal(124, 12, data.length);
    octal(136, 12, 0);
    put(148, " ".repeat(8));
    put(156, "0");
    put(257, "ustar\x0000");
    put(
      148,
      `${header
        .reduce((sum, byte) => sum + byte, 0)
        .toString(8)
        .padStart(6, "0")}\0 `,
    );
    blocks.push(
      header,
      data,
      new Uint8Array((512 - (data.length % 512)) % 512),
    );
  }
  blocks.push(new Uint8Array(1024));
  return Buffer.concat(blocks);
}

function withSums(
  files: ReadonlyMap<string, Uint8Array>,
): ReadonlyMap<string, Uint8Array> {
  const sums = [...files]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, bytes]) => `${sha256(bytes)}  ${name}\n`)
    .join("");
  return new Map(
    [...files, ["SHA256SUMS", encoder.encode(sums)] as const].toSorted(
      ([a], [b]) => (a < b ? -1 : 1),
    ),
  );
}

function withCommit(
  files: ReadonlyMap<string, Uint8Array>,
  mainModule: string,
  commit: string,
): Map<string, Uint8Array> {
  const script = Buffer.from(files.get(mainModule)!);
  const at = script.indexOf(PLACEHOLDER_COMMIT);
  if (at < 0 || script.lastIndexOf(PLACEHOLDER_COMMIT) !== at)
    throw new Error(
      `${mainModule} must hold the placeholder commit ${PLACEHOLDER_COMMIT} in one place, BUILD.commit of src/build.ts, so that the build digest leaves out only the commit.`,
    );
  return new Map([
    ...files,
    [
      mainModule,
      Buffer.concat([
        script.subarray(0, at),
        encoder.encode(commit),
        script.subarray(at + PLACEHOLDER_COMMIT.length),
      ]),
    ],
    ["REVISION", encoder.encode(`${commit}\n`)],
  ]);
}

export async function pack(
  out: string,
  commit: string = headCommit(),
): Promise<Packed> {
  const tokenizer = checkTokenizerBuild(LIBRARIES_DIR, treeDigest());
  if (!tokenizer.ok)
    throw new Error(
      `${LIBRARIES_DIR} does not hold the Tokenizer Build of this tree: ${tokenizer.detail}. Run node packages/search-tokenizer/scripts/tokenizer-build.ts, then pack again.`,
    );
  const bundle = await bundleWorker(
    join(APP, "src/index.ts"),
    PLACEHOLDER_COMMIT,
  );
  if (!bundle.exports.includes(DURABLE_OBJECT_CLASS))
    throw new Error(
      `src/index.ts exports ${bundle.exports.join(", ")}, and the manifest names the Durable Object class ${DURABLE_OBJECT_CLASS}. Export it, or change DURABLE_OBJECT_CLASS in scripts/pack.ts.`,
    );
  const code = String(bundle.modules[bundle.mainModule]!.contents);
  const { notice, failures } = await bundledNotice(
    bundle.sourcePaths,
    parseSync(bundle.mainModule, code).comments,
    join(REPOSITORY, "licences/manifest.json"),
  );
  if (failures.length > 0) throw new Error(failures.join("\n"));
  const modules = new Map(
    Object.entries(bundle.modules).map(([name, { type, contents }]) => [
      name,
      {
        type,
        bytes:
          name === bundle.mainModule
            ? encoder.encode(notice + code)
            : typeof contents === "string"
              ? encoder.encode(contents)
              : contents,
      },
    ]),
  );
  const engine = modules.get(SQLITE_ENGINE.file);
  if (
    engine === undefined ||
    sha256(engine.bytes) !== tokenizer.build.sha256[SQLITE_ENGINE.file]
  )
    throw new Error(
      `The ${SQLITE_ENGINE.file} of the bundle differs from its line in ${join(LIBRARIES_DIR, "SHA256SUMS")}. Run node packages/search-tokenizer/scripts/tokenizer-build.ts, then pack again.`,
    );
  const script = modules.get(bundle.mainModule)!.bytes.length;
  const gzip = [...modules.values()].reduce(
    (total, { bytes }) => total + gzipSync(bytes, { level: 9 }).length,
    0,
  );
  if (script > SCRIPT_LIMIT_BYTES)
    throw new Error(
      `${bundle.mainModule} has ${script} B, more than the limit of ${SCRIPT_LIMIT_BYTES} B. Find the module that grew with the moduleIds of the bundle.`,
    );
  if (gzip > CLOUDFLARE_GZIP_LIMIT_BYTES)
    throw new Error(
      `The modules have ${gzip} B after gzip, more than Cloudflare's limit of ${CLOUDFLARE_GZIP_LIMIT_BYTES} B.`,
    );
  const manifest: Manifest = {
    mainModule: bundle.mainModule,
    modules: [...modules].map(([name, { type }]) => ({ name, type })),
    ...COMPATIBILITY,
    durableObject: { exportName: DURABLE_OBJECT_CLASS, storage: "sqlite" },
  };
  const files = new Map<string, Uint8Array>([
    ...[...modules].map(([name, { bytes }]) => [name, bytes] as const),
    ["manifest.json", encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`)],
    ["LICENSE", readFileSync(join(REPOSITORY, "LICENSE"))],
    ["NOTICE", readFileSync(join(REPOSITORY, "NOTICE"))],
    [
      "NOTICE.sqlite-engine",
      readFileSync(join(REPOSITORY, "packages/search-tokenizer/NOTICE")),
    ],
    ["REVISION", encoder.encode(`${PLACEHOLDER_COMMIT}\n`)],
  ]);
  const digest = sha256(tar(withSums(files)));
  const archive = gzipSync(
    tar(
      withSums(
        withCommit(files, bundle.mainModule, commit).set(
          "BUILD_DIGEST",
          encoder.encode(`${digest}\n`),
        ),
      ),
    ),
    { level: 9 },
  );
  archive[9] = GZIP_OS_UNIX;
  mkdirSync(out, { recursive: true });
  const file = join(out, assetName(digest));
  writeFileSync(`${file}.partial`, archive);
  renameSync(`${file}.partial`, file);
  return {
    file,
    digest,
    bytes: {
      script,
      wasm: Object.fromEntries(
        [...modules]
          .filter(([, { type }]) => type === "wasm")
          .map(([name, { bytes }]) => [name, bytes.length]),
      ),
      gzip,
    },
  };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { out: { type: "string" } },
    strict: true,
  });
  if (values.out === undefined)
    throw new Error(
      "Name the folder of the tarball: node apps/cloud-replica/scripts/pack.ts --out <folder>",
    );
  const { file, bytes } = await pack(values.out);
  const { "sqlite-engine.wasm": engine = 0, ...trampolines } = bytes.wasm;
  console.log(
    `${file}: worker.mjs ${bytes.script} B, sqlite-engine.wasm ${engine} B, ${Object.keys(trampolines).length} trampoline modules ${Object.values(trampolines).reduce((a, b) => a + b, 0)} B, all modules after gzip ${bytes.gzip} B`,
  );
}
