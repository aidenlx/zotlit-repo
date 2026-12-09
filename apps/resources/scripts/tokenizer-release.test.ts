import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BINARIES } from "@zotlit/search-tokenizer/libraries.ts";
import type { StoreAnswer } from "@zotlit/search-tokenizer/tokenizer-build.ts";

import type { Verified } from "./tokenizer-release.ts";
import {
  checkTokenizerOrigin,
  checkTokenizerRelease,
} from "./tokenizer-release.ts";

describe("the release check of the Search Tokenizer in the Resource Pack", () => {
  let repository: string;
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=probe",
        "-c",
        "user.email=probe@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "tag.gpgSign=false",
        ...args,
      ],
      { cwd: repository },
    );
  const source = () =>
    join(repository, "packages", "search-tokenizer", "src", "lib.rs");

  beforeEach(async () => {
    repository = await mkdtemp(join(tmpdir(), "zotlit-tokenizer-release-"));
    await mkdir(join(repository, "packages", "search-tokenizer", "src"), {
      recursive: true,
    });
    git("init", "--quiet");
    await writeFile(source(), "pub const VERSION: u32 = 3;\n");
    await writeFile(join(repository, "README.md"), "one\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "one");
  });

  afterEach(async () => {
    await rm(repository, { recursive: true, force: true });
  });

  it("passes when the tokenizer source is the same as at the tag of the pack's version", async () => {
    git("tag", "resources-1.0.0");
    await writeFile(join(repository, "README.md"), "two\n");
    git("commit", "--quiet", "--all", "-m", "two");
    expect(checkTokenizerRelease(repository, "1.0.0").ok).toBe(true);
  });

  it("fails when the tokenizer source changed since the tag of the pack's version", async () => {
    git("tag", "resources-1.0.0");
    await writeFile(source(), "pub const VERSION: u32 = 4;\n");
    git("commit", "--quiet", "--all", "-m", "two");
    expect(checkTokenizerRelease(repository, "1.0.0")).toEqual({
      ok: false,
      message:
        "raise the version of the Resource Pack: its Search Tokenizer changed since resources-1.0.0",
    });
  });

  it("passes when the pack's version has no tag", async () => {
    git("tag", "resources-1.0.0");
    await writeFile(source(), "pub const VERSION: u32 = 4;\n");
    git("commit", "--quiet", "--all", "-m", "two");
    expect(checkTokenizerRelease(repository, "1.0.1").ok).toBe(true);
  });
});

describe("the release check of the origin of the Tokenizer Build", () => {
  const DIGEST = "1".repeat(64);
  const URL = `https://store.invalid/${DIGEST}.tar.gz`;
  let root: string;
  let folder: string;
  let archive: Uint8Array;
  const verified: string[] = [];

  const sha256 = (text: string) =>
    createHash("sha256").update(text).digest("hex");

  async function writeBuild(directory: string, change = "") {
    await mkdir(directory, { recursive: true });
    for (const { file } of BINARIES)
      await writeFile(join(directory, file), `${file}${change}`);
    await writeFile(
      join(directory, "SHA256SUMS"),
      BINARIES.map(
        ({ file }) => `${sha256(`${file}${change}`)}  ${file}\n`,
      ).join(""),
    );
    await writeFile(join(directory, "SOURCE_DIGEST"), `${DIGEST}\n`);
    await writeFile(join(directory, "RUN"), "https://github.invalid/runs/1\n");
    await writeFile(join(directory, "REVISION"), `${"a".repeat(40)}\n`);
  }

  const origin = (
    answer: StoreAnswer | undefined,
    verify: Verified = { ok: true },
  ) => ({
    store: {
      url: () => URL,
      get: async (): Promise<StoreAnswer> =>
        answer ?? { kind: "found", archive },
    },
    verify: (asset: string) => {
      verified.push(asset);
      return verify;
    },
  });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "zotlit-tokenizer-origin-test-"));
    folder = join(root, "libraries");
    await writeBuild(join(root, "asset"));
    archive = execFileSync("tar", ["-czf", "-", "."], {
      cwd: join(root, "asset"),
    });
    verified.length = 0;
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("passes when the stored asset is attested and the folder holds it", async () => {
    await writeBuild(folder);
    expect(
      await checkTokenizerOrigin(DIGEST, folder, origin(undefined)),
    ).toEqual({
      ok: true,
      line: `The Tokenizer Build in ${folder} is ${URL}, attested by aidenlx/zotlit-repo/.github/workflows/tokenizer-store.yml on refs/heads/next or refs/heads/main.`,
    });
    expect(verified).toHaveLength(1);
  });

  it("fails when gh attestation verify refuses the stored asset, and names the digest and the Release workflow", async () => {
    await writeBuild(folder);
    const result = await checkTokenizerOrigin(
      DIGEST,
      folder,
      origin(undefined, {
        ok: false,
        detail: "expected SourceRepositoryRef to be refs/heads/main",
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.ok || result.message).toContain(DIGEST);
    expect(result.ok || result.message).toContain(
      "gh attestation verify refused it: expected SourceRepositoryRef to be refs/heads/main",
    );
    expect(result.ok || result.message).toContain(
      "Start the Release workflow on next",
    );
  });

  it("fails when the store has no asset of the digest", async () => {
    await writeBuild(folder);
    const result = await checkTokenizerOrigin(
      DIGEST,
      folder,
      origin({ kind: "absent" }),
    );
    expect(result.ok || result.message).toContain(`${DIGEST} only as ${URL}`);
    expect(result.ok || result.message).toContain(
      "the store has no such asset",
    );
    expect(verified).toEqual([]);
  });

  it("fails when the folder holds another build than the stored asset", async () => {
    for (const change of [" built on this computer", null]) {
      await rm(folder, { recursive: true, force: true });
      if (change !== null) await writeBuild(folder, change);
      const result = await checkTokenizerOrigin(
        DIGEST,
        folder,
        origin(undefined),
      );
      expect(result.ok || result.message).toContain(
        `the SHA256SUMS of ${folder} differ from the SHA256SUMS of that asset`,
      );
    }
  });
});
