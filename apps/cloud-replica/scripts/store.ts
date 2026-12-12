#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

export const REPOSITORY = "aidenlx/zotlit-repo";
export const RELEASE = "cloud-replica-builds";
export const SIGNER_WORKFLOW = `${REPOSITORY}/.github/workflows/cloud-replica-build.yml`;
export const SOURCE_REF = "refs/heads/next";

export const PLACEHOLDER_COMMIT = "0".repeat(40);

const DIGEST = /^[0-9a-f]{64}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;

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
  readonly folder: string;
  readonly digest: string;
  readonly revision: string;
  readonly manifest: Manifest;
}

export function checkBuild(folder: string, digest: string): CheckedBuild {
  const read = (name: string) => readFileSync(join(folder, name));
  const sums = new Map(
    read("SHA256SUMS")
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const [sum = "", name = ""] = line.split("  ");
        return [name, sum] as const;
      }),
  );
  const listed = [...sums.keys(), "SHA256SUMS"].toSorted().join(" ");
  const held = readdirSync(folder).toSorted().join(" ");
  if (held !== listed)
    throw new Error(
      `The build holds ${held}, and its SHA256SUMS lists ${listed}. Do not deploy it.`,
    );
  const linked = readdirSync(folder).filter((name) => {
    const stat = lstatSync(join(folder, name));
    return !stat.isFile() || stat.nlink !== 1;
  });
  if (linked.length > 0)
    throw new Error(
      `The build holds ${linked.join(", ")}, which is not a plain file: a link or a folder. Do not deploy it.`,
    );
  for (const [name, sum] of sums)
    if (sha256(read(name)) !== sum)
      throw new Error(
        `The SHA-256 of ${name} differs from its line in SHA256SUMS. Do not deploy the build.`,
      );
  const written = withSums(
    new Map([...sums.keys()].map((name) => [name, read(name)])),
  ).get("SHA256SUMS")!;
  if (!read("SHA256SUMS").equals(written))
    throw new Error(
      `SHA256SUMS is not in the form that pack.ts writes: one line "<SHA-256>  <name>" for each other file, in the order of the names. Do not deploy the build.`,
    );
  const stored = read("BUILD_DIGEST").toString("utf8");
  if (stored !== `${digest}\n`)
    throw new Error(
      `The build has the build digest ${JSON.stringify(stored)}, and ${digest} was asked for. Do not deploy it.`,
    );
  const manifest = JSON.parse(
    read("manifest.json").toString("utf8"),
  ) as Manifest;
  const missing = manifest.modules.filter(({ name }) => !sums.has(name));
  if (missing.length > 0 || !sums.has(manifest.mainModule))
    throw new Error(
      `The manifest names modules that the build does not hold: ${[manifest.mainModule, ...missing.map(({ name }) => name)].join(", ")}. Do not deploy it.`,
    );
  const text = read("REVISION").toString("utf8");
  const revision = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (!isCommit(revision))
    throw new Error(
      `REVISION holds ${JSON.stringify(text)}, which is not a commit of 40 lower-case hex characters. Do not deploy the build.`,
    );
  const script = read(manifest.mainModule);
  const at = script.indexOf(revision);
  if (at < 0 || script.lastIndexOf(revision) !== at)
    throw new Error(
      `${manifest.mainModule} must hold the commit ${revision} of REVISION in one place. Do not deploy the build.`,
    );
  const computed = buildDigest(
    new Map(
      [...sums.keys()]
        .filter((name) => name !== "BUILD_DIGEST")
        .map((name) => [
          name,
          name === "REVISION"
            ? encoder.encode(`${PLACEHOLDER_COMMIT}\n`)
            : name === manifest.mainModule
              ? Buffer.concat([
                  script.subarray(0, at),
                  encoder.encode(PLACEHOLDER_COMMIT),
                  script.subarray(at + revision.length),
                ])
              : read(name),
        ]),
    ),
  );
  if (computed !== digest)
    throw new Error(
      `The content of the build gives the build digest ${computed}, and ${digest} was asked for. Do not deploy it.`,
    );
  return { folder, digest, revision, manifest };
}

export async function fetchBuild(
  digest: string,
  out: string,
): Promise<CheckedBuild & { readonly sha256: string }> {
  const url = assetUrl(parseDigest(digest));
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(
      response.status === 404
        ? `The store has no build of the build digest ${digest} (${url}). The workflow Cloud Replica Build writes it on a push to next.`
        : `The store answered HTTP ${response.status} for ${url}. Run the command again.`,
    );
  mkdirSync(dirname(resolve(out)), { recursive: true });
  using work = mkdtempDisposableSync(
    join(dirname(resolve(out)), ".cloud-replica-"),
  );
  const archive = join(work.path, assetName(digest));
  const bytes = new Uint8Array(await response.arrayBuffer());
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
  const folder = join(work.path, "build");
  mkdirSync(folder);
  execFileSync("tar", ["-xzf", archive, "-C", folder]);
  checkBuild(folder, digest);
  rmSync(out, { recursive: true, force: true });
  renameSync(folder, out);
  return { ...checkBuild(out, digest), sha256: sha256(bytes) };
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
        "  node store.ts fetch <digest> --out <dir>   download, verify the attestation, unpack and check the build",
      ].join("\n"),
    );
}
