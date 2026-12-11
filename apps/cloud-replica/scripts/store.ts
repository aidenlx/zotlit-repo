#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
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

const DIGEST = /^[0-9a-f]{64}$/u;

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
      `${JSON.stringify(digest)} is not a source digest: give the 64 lower-case hex characters that apps/cloud-replica/scripts/source-digest.ts prints.`,
    );
  return digest;
}

/** Asks the store for the build of a digest. A release that does not exist holds no build: the answer is "absent". */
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

/** Checks an unpacked build: it holds the files of SHA256SUMS and no other, each with its sum, the digest that was asked for, and each module of its manifest. */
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
  for (const [name, sum] of sums)
    if (createHash("sha256").update(read(name)).digest("hex") !== sum)
      throw new Error(
        `The SHA-256 of ${name} differs from its line in SHA256SUMS. Do not deploy the build.`,
      );
  const stored = read("SOURCE_DIGEST").toString("utf8").trim();
  if (stored !== digest)
    throw new Error(
      `The build has the source digest ${stored}, and ${digest} was asked for. Do not deploy it.`,
    );
  const manifest = JSON.parse(
    read("manifest.json").toString("utf8"),
  ) as Manifest;
  const missing = manifest.modules.filter(({ name }) => !sums.has(name));
  if (missing.length > 0 || !sums.has(manifest.mainModule))
    throw new Error(
      `The manifest names modules that the build does not hold: ${[manifest.mainModule, ...missing.map(({ name }) => name)].join(", ")}. Do not deploy it.`,
    );
  return {
    folder,
    digest,
    revision: read("REVISION").toString("utf8").trim(),
    manifest,
  };
}

/**
 * Downloads the build of a digest from the store, checks its attestation with `gh attestation verify` (signed by the workflow cloud-replica-build.yml on next of this repository), unpacks it and checks it. The checked build goes to `out`.
 */
export async function fetchBuild(
  digest: string,
  out: string,
): Promise<CheckedBuild & { readonly sha256: string }> {
  const url = assetUrl(parseDigest(digest));
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(
      response.status === 404
        ? `The store has no build of the source digest ${digest} (${url}). The workflow Cloud Replica Build writes it on a push to next.`
        : `The store answered HTTP ${response.status} for ${url}. Run the command again.`,
    );
  mkdirSync(dirname(resolve(out)), { recursive: true });
  const work = mkdtempSync(join(dirname(resolve(out)), ".cloud-replica-"));
  try {
    const archive = join(work, assetName(digest));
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
    const folder = join(work, "build");
    mkdirSync(folder);
    execFileSync("tar", ["-xzf", archive, "-C", folder]);
    checkBuild(folder, digest);
    rmSync(out, { recursive: true, force: true });
    renameSync(folder, out);
    return {
      ...checkBuild(out, digest),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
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
