#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { parseSync } from "vite";

import { bundledNotice } from "@zotlit/scripts/worker-notices";

import {
  APP,
  buildFacts,
  bundleWorker,
  COMPATIBILITY,
  REPOSITORY,
} from "./bundle.ts";
import { digestInputs, sourceDigest } from "./source-digest.ts";
import type { Manifest } from "./store.ts";
import { assetName } from "./store.ts";

const DURABLE_OBJECT_CLASS = "Replica";
const SCRIPT_LIMIT_BYTES = 5_000_000;
/** Cloudflare's limit of a Worker on a paid plan: 10 MB after gzip. */
const GZIP_LIMIT_BYTES = 10 * 1024 * 1024;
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

export async function pack(out: string): Promise<Packed> {
  const bundle = await bundleWorker(join(APP, "src/index.ts"));
  if (!bundle.exports.includes(DURABLE_OBJECT_CLASS))
    throw new Error(
      `src/index.ts exports ${bundle.exports.join(", ")}, and the manifest names the Durable Object class ${DURABLE_OBJECT_CLASS}. Export it, or change DURABLE_OBJECT_CLASS in scripts/pack.ts.`,
    );
  const digest = sourceDigest(digestInputs(bundle));
  const code = String(bundle.modules[bundle.mainModule]!.contents);
  const { notice, failures } = await bundledNotice(
    bundle.sources,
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
  const script = modules.get(bundle.mainModule)!.bytes.length;
  const gzip = [...modules.values()].reduce(
    (total, { bytes }) => total + gzipSync(bytes, { level: 9 }).length,
    0,
  );
  if (script > SCRIPT_LIMIT_BYTES)
    throw new Error(
      `${bundle.mainModule} has ${script} B, more than the limit of ${SCRIPT_LIMIT_BYTES} B. Find the module that grew with the moduleIds of the bundle.`,
    );
  if (gzip > GZIP_LIMIT_BYTES)
    throw new Error(
      `The modules have ${gzip} B after gzip, more than Cloudflare's limit of ${GZIP_LIMIT_BYTES} B.`,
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
    ["REVISION", encoder.encode(`${buildFacts().commit}\n`)],
    ["SOURCE_DIGEST", encoder.encode(`${digest}\n`)],
  ]);
  files.set(
    "SHA256SUMS",
    encoder.encode(
      [...files.keys()]
        .toSorted()
        .map((name) => `${sha256(files.get(name)!)}  ${name}\n`)
        .join(""),
    ),
  );
  const archive = gzipSync(
    tar(new Map([...files].toSorted(([a], [b]) => (a < b ? -1 : 1)))),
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
