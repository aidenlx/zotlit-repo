#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempDisposableSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

export const REPOSITORY = "aidenlx/zotlit-repo";
export const RELEASE = "cloud-replica-builds";
export const SIGNER_WORKFLOW = `${REPOSITORY}/.github/workflows/cloud-replica-build.yml`;
export const SOURCE_REF = "refs/heads/next";

export const PLACEHOLDER_COMMIT = "0".repeat(40);

const DIGEST = /^[0-9a-f]{64}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;
const NAME = /^\w[\w.-]*$/u;
const OCTAL_SIZE = /^[0-7]{11}\0$/u;
const BLOCK = 512;
const SIZE_LIMIT_BYTES = 64 * 1024 * 1024;

export const isCommit = (text: string): boolean => COMMIT.test(text);

const encoder = new TextEncoder();

export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export function tar(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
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

export function withSums(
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

export const buildDigest = (files: ReadonlyMap<string, Uint8Array>): string =>
  sha256(tar(withSums(files)));

export const assetName = (digest: string): string =>
  `cloud-replica-${digest}.tar.gz`;

export const assetUrl = (digest: string): string =>
  `https://github.com/${REPOSITORY}/releases/download/${RELEASE}/${assetName(digest)}`;

export type Lookup =
  | { readonly kind: "found" | "absent"; readonly url: string }
  | {
      readonly kind: "unreachable";
      readonly url: string;
      readonly detail: string;
    };

function parseDigest(digest: string): string {
  if (!DIGEST.test(digest))
    throw new Error(
      `${JSON.stringify(digest)} is not a build digest: give the 64 lower-case hex characters of the name of an asset cloud-replica-<digest>.tar.gz, or of the BUILD_DIGEST of a build.`,
    );
  return digest;
}

export async function lookUp(
  digest: string,
  fetchAsset: typeof fetch = fetch,
): Promise<Lookup> {
  const url = assetUrl(parseDigest(digest));
  try {
    const { status } = await fetchAsset(url, {
      method: "HEAD",
      redirect: "manual",
    });
    if (status === 302 || status === 200) return { kind: "found", url };
    if (status === 404) return { kind: "absent", url };
    return { kind: "unreachable", url, detail: `HTTP ${status}` };
  } catch (error) {
    return { kind: "unreachable", url, detail: String(error) };
  }
}

export interface Manifest {
  readonly mainModule: string;
  readonly modules: readonly {
    readonly name: string;
    readonly type: "esm" | "wasm";
  }[];
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  readonly durableObject: {
    readonly exportName: string;
    readonly storage: "sqlite";
  };
}

export interface CheckedBuild {
  readonly digest: string;
  readonly revision: string;
  readonly manifest: Manifest;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

function untar(archive: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let at = 0;
  for (;;) {
    const header = archive.subarray(at, at + BLOCK);
    if (header.length < BLOCK)
      throw new Error(
        `The archive ends at byte ${archive.length} with no end-of-archive blocks. Do not deploy the build.`,
      );
    if (header.every((byte) => byte === 0)) break;
    const field = (offset: number, length: number) =>
      header.toString("latin1", offset, offset + length);
    const name = field(0, 100).replace(/\0+$/u, "");
    if (field(257, 8) !== "ustar\x0000" || field(156, 1) !== "0")
      throw new Error(
        `The archive holds ${JSON.stringify(name)} with the magic ${JSON.stringify(field(257, 8))} and the type ${JSON.stringify(field(156, 1))}, which is not a regular file in a plain ustar header: pack.ts writes no link, folder, device, FIFO, PAX header or GNU header. Do not deploy the build.`,
      );
    if (!NAME.test(name))
      throw new Error(
        `The archive holds the name ${JSON.stringify(name)}: pack.ts writes only names of letters, digits, "_", "." and "-" that start with a letter, a digit or "_", with no "/", no ".." and no NUL. Do not deploy the build.`,
      );
    if (files.has(name))
      throw new Error(
        `The archive holds ${name} two times. Do not deploy the build.`,
      );
    const size = field(124, 12);
    const length = Number.parseInt(size, 8);
    if (!OCTAL_SIZE.test(size) || length > archive.length - at - BLOCK)
      throw new Error(
        `The entry ${name} has the size ${JSON.stringify(size)}, and ${archive.length - at - BLOCK} B of the archive follow its header. Do not deploy the build.`,
      );
    files.set(name, archive.subarray(at + BLOCK, at + BLOCK + length));
    at += BLOCK + Math.ceil(length / BLOCK) * BLOCK;
  }
  if (
    archive.length !== at + 2 * BLOCK ||
    archive.subarray(at).some((byte) => byte !== 0)
  )
    throw new Error(
      `The archive does not end with the two zero blocks after its last entry that pack.ts writes: it holds ${archive.length - at} B from there. Do not deploy the build.`,
    );
  return files;
}

export function checkBuild(asset: Uint8Array, digest: string): CheckedBuild {
  let archive: Buffer;
  try {
    archive = gunzipSync(asset, { maxOutputLength: SIZE_LIMIT_BYTES });
  } catch (error) {
    throw new Error(
      `The asset is not a gzip file of a tar of at most ${SIZE_LIMIT_BYTES} B (${String(error)}). Do not deploy it.`,
      { cause: error },
    );
  }
  const files = untar(archive);
  const listed = new Map([...files].filter(([name]) => name !== "SHA256SUMS"));
  if (!archive.equals(tar(withSums(listed))))
    throw new Error(
      `The archive is not the tar that pack.ts writes for its files: the order of the names, a field of a header, the padding or a line of SHA256SUMS differs. Do not deploy the build.`,
    );
  const text = (name: string) => files.get(name)?.toString("utf8") ?? "";
  if (text("BUILD_DIGEST") !== `${digest}\n`)
    throw new Error(
      `The build has the build digest ${JSON.stringify(text("BUILD_DIGEST"))}, and ${digest} was asked for. Do not deploy it.`,
    );
  const manifest = JSON.parse(text("manifest.json")) as Manifest;
  const revision = text("REVISION").slice(0, -1);
  if (!isCommit(revision) || text("REVISION") !== `${revision}\n`)
    throw new Error(
      `REVISION holds ${JSON.stringify(text("REVISION"))}, which is not a commit of 40 lower-case hex characters and one line end. Do not deploy the build.`,
    );
  const script = files.get(manifest.mainModule);
  const at = script?.indexOf(revision) ?? -1;
  if (script === undefined || at < 0 || script.lastIndexOf(revision) !== at)
    throw new Error(
      `${manifest.mainModule} must hold the commit ${revision} of REVISION in one place. Do not deploy the build.`,
    );
  const computed = buildDigest(
    new Map(
      [...listed]
        .filter(([name]) => name !== "BUILD_DIGEST")
        .map(([name, bytes]) => [
          name,
          name === "REVISION"
            ? encoder.encode(`${PLACEHOLDER_COMMIT}\n`)
            : name === manifest.mainModule
              ? Buffer.concat([
                  script.subarray(0, at),
                  encoder.encode(PLACEHOLDER_COMMIT),
                  script.subarray(at + revision.length),
                ])
              : bytes,
        ]),
    ),
  );
  if (computed !== digest)
    throw new Error(
      `The content of the build gives the build digest ${computed}, and ${digest} was asked for. Do not deploy it.`,
    );
  return { digest, revision, manifest, files };
}

export async function fetchBuild(
  digest: string,
  out: string,
): Promise<
  CheckedBuild & { readonly folder: string; readonly sha256: string }
> {
  const url = assetUrl(parseDigest(digest));
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(
      response.status === 404
        ? `The store has no build of the build digest ${digest} (${url}). The workflow Cloud Replica Build writes it on a push to next.`
        : `The store answered HTTP ${response.status} for ${url}. Run the command again.`,
    );
  const chunks: Uint8Array[] = [];
  let received = 0;
  for await (const chunk of response.body ?? []) {
    received += chunk.length;
    if (received > SIZE_LIMIT_BYTES)
      throw new Error(
        `${url} has more than ${SIZE_LIMIT_BYTES} B, and a Cloud Replica Build has about 1.2 MB. Do not deploy it.`,
      );
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  mkdirSync(dirname(resolve(out)), { recursive: true });
  using work = mkdtempDisposableSync(
    join(dirname(resolve(out)), ".cloud-replica-"),
  );
  const archive = join(work.path, assetName(digest));
  writeFileSync(archive, bytes);
  execFileSync(
    "gh",
    [
      "attestation",
      "verify",
      archive,
      "--repo",
      REPOSITORY,
      "--signer-workflow",
      SIGNER_WORKFLOW,
      "--source-ref",
      SOURCE_REF,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const build = checkBuild(bytes, digest);
  const folder = join(work.path, "build");
  mkdirSync(folder);
  for (const [name, data] of build.files)
    writeFileSync(join(folder, name), data, { flag: "wx" });
  rmSync(out, { recursive: true, force: true });
  renameSync(folder, out);
  return { ...build, folder: out, sha256: sha256(bytes) };
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" } },
    strict: true,
  });
  const [command, digest = ""] = positionals;
  if (command === "look-up") {
    const answer = await lookUp(digest);
    if (answer.kind === "unreachable")
      throw new Error(
        `The store answered ${answer.detail} for ${answer.url}. Run the command again.`,
      );
    console.log(`${answer.kind} ${answer.url}`);
  } else if (command === "fetch" && values.out !== undefined) {
    const { folder, revision, sha256 } = await fetchBuild(digest, values.out);
    console.log(
      `${folder}: the build of ${digest} from ${REPOSITORY} at ${revision}; SHA-256 of the asset ${sha256}`,
    );
  } else
    throw new Error(
      [
        "Usage:",
        "  node store.ts look-up <digest>             print found or absent, and the address of the asset",
        "  node store.ts fetch <digest> --out <dir>   download, verify the attestation, check the build and write its files",
      ].join("\n"),
    );
}
