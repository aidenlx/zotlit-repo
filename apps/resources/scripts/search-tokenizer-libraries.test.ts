import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { sourceDigest } from "@zotlit/search-tokenizer/source-digest.ts";

import { take } from "./search-tokenizer-libraries.ts";
import { releaseCheckGaps } from "./search-tokenizer.ts";

const RUN = "https://github.com/aidenlx/zotlit-repo/actions/runs/7";
const REVISION = "3f2a9c1d0b8e7f6a5c4d3e2f1a0b9c8d7e6f5a4b";
const NAMES = [
  "search-tokenizer-darwin-arm64",
  "search-tokenizer-darwin-x64",
  "search-tokenizer-linux-arm64",
  "search-tokenizer-linux-x64",
  "search-tokenizer-win32-arm64",
  "search-tokenizer-win32-x64",
  "sqlite-engine",
];
const FILES = [
  "search-tokenizer-darwin-arm64.dylib",
  "search-tokenizer-darwin-x64.dylib",
  "search-tokenizer-linux-arm64.so",
  "search-tokenizer-linux-x64.so",
  "search-tokenizer-win32-arm64.dll",
  "search-tokenizer-win32-x64.dll",
  "sqlite-engine.wasm",
];
const NO_LIBRARIES = `${JSON.stringify(Object.fromEntries(NAMES.map((name) => [name, null])), null, 2)}\n`;
const NO_PINS = `${JSON.stringify({ packEntries: {} }, null, 2)}\n`;

const bytesOf = (file: string) => new TextEncoder().encode(`pretend ${file}`);
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

async function workspace(
  artifact: readonly string[],
  ci = true,
  digest?: string,
) {
  const root = await mkdtemp(join(tmpdir(), "zotlit-take-"));
  const tokenizer = join(root, "search-tokenizer");
  const from = join(root, "artifact");
  const packageJson = join(root, "package.json");
  await mkdir(join(tokenizer, "src"), { recursive: true });
  await mkdir(join(tokenizer, "sqlite"));
  await mkdir(join(tokenizer, "libraries"));
  await mkdir(from);
  await writeFile(
    join(tokenizer, "src", "lib.rs"),
    'pub const NAME: &str = "zotlit";\npub const VERSION: u32 = 3;\n',
  );
  await writeFile(
    join(tokenizer, "sqlite", "provenance.json"),
    JSON.stringify({ version: "3.54.1" }),
  );
  await writeFile(
    join(tokenizer, "libraries", "provenance.json"),
    NO_LIBRARIES,
  );
  await writeFile(packageJson, NO_PINS);
  for (const file of artifact) await writeFile(join(from, file), bytesOf(file));
  if (ci) {
    await writeFile(join(from, "RUN"), `${RUN}\n`);
    await writeFile(join(from, "REVISION"), `${REVISION}\n`);
  }
  if (digest !== undefined)
    await writeFile(join(from, "SOURCE_DIGEST"), `${digest}\n`);
  return {
    from,
    paths: { tokenizer, packageJson },
    libraries: join(tokenizer, "libraries"),
    [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
  };
}

describe("take of the Search Tokenizer libraries", () => {
  it("takes the seven binaries of an artifact with its run, its revision and their pins", async () => {
    await using space = await workspace(FILES);
    take(space.from, space.paths);
    const provenance = JSON.parse(
      await readFile(join(space.libraries, "provenance.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(provenance).toEqual(
      Object.fromEntries(
        NAMES.map((name) => [name, { run: RUN, revision: REVISION }]),
      ),
    );
    const { packEntries } = JSON.parse(
      await readFile(space.paths.packageJson, "utf8"),
    ) as { packEntries: Record<string, { version: string; sha256: string }> };
    expect(packEntries["search-tokenizer-win32-x64"]).toEqual({
      version: "3.1",
      sha256: sha256(bytesOf("search-tokenizer-win32-x64.dll")),
    });
    expect(packEntries["sqlite-engine"]).toEqual({
      version: "3.54.1-search3.1",
      sha256: sha256(bytesOf("sqlite-engine.wasm")),
    });
    expect(
      new Uint8Array(
        await readFile(
          join(space.libraries, "search-tokenizer-linux-arm64.so"),
        ),
      ),
    ).toEqual(bytesOf("search-tokenizer-linux-arm64.so"));
  });

  it("records the source digest of an artifact with each binary", async () => {
    const digest = "c".repeat(64);
    await using space = await workspace(FILES, true, digest);
    take(space.from, space.paths);
    expect(
      JSON.parse(
        await readFile(join(space.libraries, "provenance.json"), "utf8"),
      ),
    ).toEqual(
      Object.fromEntries(
        NAMES.map((name) => [
          name,
          { run: RUN, revision: REVISION, sourceDigest: digest },
        ]),
      ),
    );
  });

  it.each([
    ["an empty folder", [], FILES],
    [
      "an artifact without the Windows libraries",
      FILES.filter((file) => !file.endsWith(".dll")),
      ["search-tokenizer-win32-arm64.dll", "search-tokenizer-win32-x64.dll"],
    ],
  ] as const)(
    "refuses %s, names each missing file and changes nothing",
    async (_case, artifact, missing) => {
      await using space = await workspace(artifact);
      expect(() => take(space.from, space.paths)).toThrow(
        `${space.from} has no ${missing.join(", ")}`,
      );
      expect(await readdir(space.libraries)).toEqual(["provenance.json"]);
      expect(
        await readFile(join(space.libraries, "provenance.json"), "utf8"),
      ).toBe(NO_LIBRARIES);
      expect(await readFile(space.paths.packageJson, "utf8")).toBe(NO_PINS);
    },
  );
});

describe("the source digest check of a release", () => {
  it("refuses a tree whose tokenizer source differs from the recorded source digest, and passes the same tree with only an unrelated file changed", async () => {
    const repository = await mkdtemp(join(tmpdir(), "zotlit-digest-"));
    try {
      const tokenizer = join(repository, "packages", "search-tokenizer");
      await mkdir(join(tokenizer, "src"), { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd: repository });
      await writeFile(
        join(tokenizer, "src", "lib.rs"),
        "pub const VERSION: u32 = 3;\n",
      );
      await writeFile(join(tokenizer, "Cargo.lock"), "version = 4\n");
      await writeFile(join(tokenizer, "AGENTS.md"), "# Search Tokenizer\n");
      const recorded = sourceDigest(repository);
      const provenance = Object.fromEntries(
        NAMES.map((name) => [
          name,
          { run: RUN, revision: REVISION, sourceDigest: recorded },
        ]),
      );
      const gaps = () =>
        releaseCheckGaps({
          provenance,
          pins: {},
          sourceDigest: sourceDigest(repository),
        });

      await writeFile(join(tokenizer, "AGENTS.md"), "# The Search Tokenizer\n");
      await mkdir(join(tokenizer, "libraries"));
      await writeFile(join(tokenizer, "libraries", "provenance.json"), "{}\n");
      expect(gaps()).toEqual([]);

      await writeFile(
        join(tokenizer, "src", "lib.rs"),
        "pub const VERSION: u32 = 4;\n",
      );
      const changed = sourceDigest(repository);
      expect(changed).not.toBe(recorded);
      expect(gaps()).toEqual([
        `the libraries were built from the source digest ${recorded}, and this tree has the source digest ${changed}`,
      ]);
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  });
});
