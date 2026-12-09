#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { TokenizerBuild } from "@zotlit/search-tokenizer/libraries.ts";
import {
  checkBuild,
  COMMAND,
  LIBRARIES_DIR,
} from "@zotlit/search-tokenizer/libraries.ts";
import {
  REPOSITORY_ROOT,
  sourceDigest,
} from "@zotlit/search-tokenizer/source-digest.ts";
import type { TokenizerStore } from "@zotlit/search-tokenizer/tokenizer-build.ts";
import {
  githubStore,
  unpack,
} from "@zotlit/search-tokenizer/tokenizer-build.ts";

export type TokenizerRelease =
  | { readonly ok: true; readonly line: string }
  | { readonly ok: false; readonly message: string };

const REPOSITORY = "aidenlx/zotlit-repo";
const SIGNER = `${REPOSITORY}/.github/workflows/tokenizer-store.yml`;
const SOURCE_REF = "refs/heads/next";
const RENAMED_SOURCE_REF = "refs/heads/main";
const SOURCE_REFS = `${SOURCE_REF} or ${RENAMED_SOURCE_REF}`;

const hasTag = (root: string, tag: string): boolean => {
  try {
    execFileSync(
      "git",
      ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`],
      { cwd: root, stdio: "ignore" },
    );
    return true;
  } catch {
    return false;
  }
};

export function checkTokenizerRelease(
  root: string,
  version: string,
): TokenizerRelease {
  const tag = `resources-${version}`;
  if (!hasTag(root, tag))
    return {
      ok: true,
      line: `The tag ${tag} does not exist, so this version of the Resource Pack is not released yet.`,
    };
  const digest = sourceDigest(root);
  if (sourceDigest(root, tag) === digest)
    return {
      ok: true,
      line: `The Search Tokenizer of ${tag} has the source digest of this tree, ${digest}.`,
    };
  return {
    ok: false,
    message: `raise the version of the Resource Pack: its Search Tokenizer changed since ${tag}`,
  };
}

export type Verified =
  | { readonly ok: true }
  | { readonly ok: false; readonly detail: string };

export interface Origin {
  readonly store: TokenizerStore;
  readonly verify: (asset: string) => Verified;
}

const sameSums = (one: TokenizerBuild, other: TokenizerBuild): boolean => {
  const entries = Object.entries(one.sha256);
  return (
    entries.length === Object.keys(other.sha256).length &&
    entries.every(([file, sha256]) => other.sha256[file] === sha256)
  );
};

export async function checkTokenizerOrigin(
  digest: string,
  folder: string,
  { store, verify }: Origin,
): Promise<TokenizerRelease> {
  const url = store.url(digest);
  const failed = (detail: string): TokenizerRelease => ({
    ok: false,
    message: `The release takes the Tokenizer Build of the source digest ${digest} only as ${url}, stored by ${SIGNER} on ${SOURCE_REFS}: ${detail}. Start the Release workflow on next, so that it builds the Tokenizer Build of this digest and stores it, then run the release check again.`,
  });
  const answer = await store.get(digest);
  if (answer.kind === "absent") return failed("the store has no such asset");
  if (answer.kind === "unreachable")
    return failed(`the store is unreachable (${answer.detail})`);
  const temporary = mkdtempSync(join(tmpdir(), "zotlit-tokenizer-origin-"));
  try {
    const asset = join(temporary, `search-tokenizer-${digest}.tar.gz`);
    writeFileSync(asset, answer.archive);
    const verified = verify(asset);
    if (!verified.ok)
      return failed(`gh attestation verify refused it: ${verified.detail}`);
    const unpacked = join(temporary, "build");
    mkdirSync(unpacked);
    unpack(answer.archive, unpacked);
    const stored = checkBuild(unpacked, digest);
    if (!stored.ok)
      return failed(`the stored asset failed its check: ${stored.detail}`);
    const held = checkBuild(folder, digest);
    if (!held.ok || !sameSums(held.build, stored.build))
      return failed(
        `the SHA256SUMS of ${folder} differ from the SHA256SUMS of that asset; ${COMMAND} puts the stored build in the folder`,
      );
    return {
      ok: true,
      line: `The Tokenizer Build in ${folder} is ${url}, attested by ${SIGNER} on ${SOURCE_REFS}.`,
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

const ghAttestationOn = (asset: string, ref: string): Verified => {
  try {
    execFileSync(
      "gh",
      [
        "attestation",
        "verify",
        asset,
        "--repo",
        REPOSITORY,
        "--signer-workflow",
        SIGNER,
        "--source-ref",
        ref,
      ],
      { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" },
    );
    return { ok: true };
  } catch (error) {
    const stderr = (error as { readonly stderr?: unknown }).stderr;
    return {
      ok: false,
      detail:
        typeof stderr === "string" && stderr.trim() !== ""
          ? stderr.trim()
          : String(error),
    };
  }
};

const ghAttestation = (asset: string): Verified => {
  const onNext = ghAttestationOn(asset, SOURCE_REF);
  if (onNext.ok) return onNext;
  const onMain = ghAttestationOn(asset, RENAMED_SOURCE_REF);
  return onMain.ok
    ? onMain
    : { ok: false, detail: `${onNext.detail}; ${onMain.detail}` };
};

if (import.meta.main)
  await yargs(hideBin(process.argv))
    .usage(
      "tokenizer-release: check that a changed Search Tokenizer ships in a new version of the Resource Pack, and that its Tokenizer Build is the one that a run on next, or on main before its rename to next, stored",
    )
    .command(
      "$0",
      "compare the source digest of the Search Tokenizer at the tag resources-<version> with the digest of this tree, and verify the stored Tokenizer Build of this digest",
      () => {},
      async () => {
        const { version } = JSON.parse(
          readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
        ) as { readonly version: string };
        const results = [
          checkTokenizerRelease(REPOSITORY_ROOT, version),
          await checkTokenizerOrigin(sourceDigest(), LIBRARIES_DIR, {
            store: githubStore(),
            verify: ghAttestation,
          }),
        ];
        for (const result of results)
          if (result.ok) console.log(result.line);
          else {
            console.error(result.message);
            process.exitCode = 1;
          }
      },
    )
    .epilogue(
      [
        "A tokenizer Pack Entry records the version of the Resource Pack that carries it, so a new Tokenizer Build needs a new version of the pack. The check passes when the tag of this version does not exist.",
        `The Tokenizer Build in ${LIBRARIES_DIR} must be the asset of this tree's source digest in the store, and gh attestation verify must find its attestation by ${SIGNER} on ${SOURCE_REFS}. gh needs a token that can read the attestations of ${REPOSITORY} (GH_TOKEN in CI).`,
      ].join("\n"),
    )
    .strict()
    .parse();
