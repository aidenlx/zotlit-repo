#!/usr/bin/env node
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { parseSync } from "vite";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  bundledNotice,
  bundledPackages,
  noticeComment,
} from "@zotlit/scripts/bundled-notices";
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
import {
  assetName,
  buildDigest,
  isCommit,
  PLACEHOLDER_COMMIT,
  sha256,
  tar,
  withSums,
} from "./store.ts";

const COMMIT_KEY = '"commit": "';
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

export function withCommit(
  files: ReadonlyMap<string, Uint8Array>,
  mainModule: string,
  commit: string,
): Map<string, Uint8Array> {
  if (!isCommit(commit))
    throw new Error(
      `${JSON.stringify(commit)} is not a commit: give the 40 lower-case hex characters that git rev-parse HEAD prints.`,
    );
  const script = Buffer.from(files.get(mainModule)!);
  const at =
    script.indexOf(`${COMMIT_KEY}${PLACEHOLDER_COMMIT}"`) + COMMIT_KEY.length;
  if (
    at < COMMIT_KEY.length ||
    script.indexOf(PLACEHOLDER_COMMIT) !== at ||
    script.lastIndexOf(PLACEHOLDER_COMMIT) !== at
  )
    throw new Error(
      `${mainModule} must hold the placeholder commit ${PLACEHOLDER_COMMIT} in one place, as BUILD.commit of src/build.ts, so that the build digest leaves out only the commit.`,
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
  const { notice, failures } = await bundledNotice(bundle.mainModule, {
    packages: await bundledPackages(bundle.sourcePaths),
    comments: parseSync(bundle.mainModule, code).comments,
  });
  if (failures.length > 0) throw new Error(failures.join("\n"));
  const modules = new Map(
    Object.entries(bundle.modules).map(([name, { type, contents }]) => [
      name,
      {
        type,
        bytes:
          name === bundle.mainModule
            ? encoder.encode(noticeComment(notice) + code)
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
    wordSearch: "index",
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
  const digest = buildDigest(files);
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
  const { out } = await yargs(hideBin(process.argv))
    .usage("$0 --out <folder>\n\nBuild the Cloud Replica Build as a tarball.")
    .option("out", {
      type: "string",
      demandOption: true,
      requiresArg: true,
      describe: "the folder of the tarball",
    })
    .parserConfiguration({ "duplicate-arguments-array": false })
    .strict()
    .demandCommand(0, 0)
    .version(false)
    .parse();
  const { file, bytes } = await pack(out);
  const { "sqlite-engine.wasm": engine = 0, ...trampolines } = bytes.wasm;
  console.log(
    `${file}: worker.mjs ${bytes.script} B, sqlite-engine.wasm ${engine} B, ${Object.keys(trampolines).length} trampoline modules ${Object.values(trampolines).reduce((a, b) => a + b, 0)} B, all modules after gzip ${bytes.gzip} B`,
  );
}
