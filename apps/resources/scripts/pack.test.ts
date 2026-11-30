import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { PACK_INDEX_BYTES, parseIndex } from "@zotlit/resource-pack/format.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";

import { buildResourcePack } from "./pack.ts";
import {
  artifactGaps,
  releaseCheckGaps,
  releaseGaps,
  sourceDigestGaps,
} from "./search-tokenizer.ts";

const PANDOC_VERSION = "3.10";
const PANDOC_BINARY = new TextEncoder().encode("\0asm pretend pandoc");
const PANDOC_LICENSE =
  "Pandoc is released under the [GPL], version 2 or later:\n\nCopyright (C) 2006-2024 John MacFarlane\n";

const SQLITE_VERSION = "3.54.1-search1.1";
const SQLITE_BINARY = new TextEncoder().encode("\0asm pretend sqlite");

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

async function installedPandoc(version = PANDOC_VERSION) {
  const packageDir = await mkdtemp(join(tmpdir(), "zotlit-pandoc-wasm-"));
  await mkdir(join(packageDir, "src"), { recursive: true });
  await writeFile(join(packageDir, "pandoc-version.txt"), `${version}\n`);
  await writeFile(join(packageDir, "LICENSE"), PANDOC_LICENSE);
  await writeFile(join(packageDir, "src", "pandoc.wasm"), PANDOC_BINARY);
  return {
    packageDir,
    [Symbol.asyncDispose]: () =>
      rm(packageDir, { recursive: true, force: true }),
  };
}

const TOKENIZER_VERSION = "1.1";
const MAC_LIBRARY = new TextEncoder().encode("\xcf\xfa\xed\xfe pretend dylib");
const LINUX_LIBRARY = new TextEncoder().encode("\x7fELF pretend so");
const UNICODE_NOTICE =
  "UNICODE LICENSE V3\n\nCopyright © 2020-2024 Unicode, Inc.\n";

const ENGINE_FILE = { "sqlite-engine.wasm": SQLITE_BINARY };
const ENGINE_BUILT = { "sqlite-engine": "local" } as const;

async function installedTokenizer(
  libraries: Readonly<Record<string, Uint8Array>> = ENGINE_FILE,
  provenance: Readonly<Record<string, unknown>> = ENGINE_BUILT,
) {
  const packageDir = await mkdtemp(join(tmpdir(), "zotlit-search-tokenizer-"));
  await mkdir(join(packageDir, "libraries"), { recursive: true });
  await writeFile(join(packageDir, "NOTICE"), UNICODE_NOTICE);
  for (const [file, bytes] of Object.entries(libraries))
    await writeFile(join(packageDir, "libraries", file), bytes);
  await writeFile(
    join(packageDir, "libraries", "provenance.json"),
    JSON.stringify(provenance),
  );
  return {
    packageDir,
    [Symbol.asyncDispose]: () =>
      rm(packageDir, { recursive: true, force: true }),
  };
}

const PINS = {
  "pandoc-engine": { version: PANDOC_VERSION, sha256: sha256(PANDOC_BINARY) },
  "sqlite-engine": { version: SQLITE_VERSION, sha256: sha256(SQLITE_BINARY) },
};

const readPinned = (pack: Uint8Array, name: keyof typeof PINS) =>
  readPackEntry(bytesRange(pack), { name, ...PINS[name] });

const versionInIndex = (pack: Uint8Array, name: string) =>
  parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!.entries.find(
    (entry) => entry.name === name,
  )!.upstreamVersion;

describe("buildResourcePack", () => {
  it("packs the Pandoc Engine of the installed package, with the GPL text and the source of its version", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer();
    const pack = await buildResourcePack({
      pins: PINS,
      pandocWasm: pandoc.packageDir,
      searchTokenizer: tokenizer.packageDir,
    });

    const read = await readPinned(pack, "pandoc-engine");
    expect(read.ok && Array.from(read.bytes)).toEqual(
      Array.from(PANDOC_BINARY),
    );
    const text = new TextDecoder().decode(pack);
    expect(text).toContain("Copyright (C) 2006-2024 John MacFarlane");
    expect(text).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(text).toContain("Version 2, June 1991");
    expect(text).toContain("https://github.com/jgm/pandoc/tree/3.10");
  });

  it("refuses Pandoc bytes that differ from the pin", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer();
    await expect(
      buildResourcePack({
        pins: {
          ...PINS,
          "pandoc-engine": { version: PANDOC_VERSION, sha256: "0".repeat(64) },
        },
        pandocWasm: pandoc.packageDir,
        searchTokenizer: tokenizer.packageDir,
      }),
    ).rejects.toThrow(
      `The bytes of "pandoc-engine" hash to ${sha256(PANDOC_BINARY)}, and its pin is ${"0".repeat(64)}`,
    );
  });

  it("refuses an installed Pandoc of another version than the pin", async () => {
    await using pandoc = await installedPandoc("3.11");
    await using tokenizer = await installedTokenizer();
    await expect(
      buildResourcePack({
        pins: PINS,
        pandocWasm: pandoc.packageDir,
        searchTokenizer: tokenizer.packageDir,
      }),
    ).rejects.toThrow(
      'The installed pandoc-wasm holds Pandoc 3.11, and the pin of "pandoc-engine" is 3.10',
    );
  });

  it("packs the SQLite engine of the Search Tokenizer package, with the public domain statement, the Unicode licence and the source", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer();
    const pack = await buildResourcePack({
      pins: PINS,
      pandocWasm: pandoc.packageDir,
      searchTokenizer: tokenizer.packageDir,
    });

    const read = await readPinned(pack, "sqlite-engine");
    expect(read.ok && Array.from(read.bytes)).toEqual(
      Array.from(SQLITE_BINARY),
    );
    expect(versionInIndex(pack, "sqlite-engine")).toBe(SQLITE_VERSION);
    const text = new TextDecoder().decode(pack);
    expect(text).toContain("dedicated to the public domain");
    expect(text).toContain("UNICODE LICENSE V3");
    expect(text).toContain(
      "https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer",
    );
  });

  it("compresses an entry at least as small as the writer's own gzip does", async () => {
    const binary = new Uint8Array(
      await readFile(
        fileURLToPath(
          import.meta
            .resolve("@zotlit/search-tokenizer/libraries/sqlite-engine.wasm"),
        ),
      ),
    );
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer();
    await writeFile(join(pandoc.packageDir, "src", "pandoc.wasm"), binary);
    const pins = {
      ...PINS,
      "pandoc-engine": { version: PANDOC_VERSION, sha256: sha256(binary) },
    };
    const lengthOf = (pack: Uint8Array) =>
      parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!.entries.find(
        ({ name }) => name === "pandoc-engine",
      )!.length;

    const built = await buildResourcePack({
      pins,
      pandocWasm: pandoc.packageDir,
      searchTokenizer: tokenizer.packageDir,
    });
    const plain = await writePack({
      entries: [
        { name: "pandoc-engine", bytes: binary, sha256: sha256(binary) },
      ],
    });

    expect(lengthOf(built)).toBeLessThan(lengthOf(plain));
    const read = await readPackEntry(bytesRange(built), {
      name: "pandoc-engine",
      ...pins["pandoc-engine"],
    });
    expect(read.ok && read.bytes.length).toBe(binary.length);
  });
});

describe("the Search Tokenizer in the Resource Pack", () => {
  const TOKENIZER_PINS = {
    ...PINS,
    "search-tokenizer-darwin-arm64": {
      version: TOKENIZER_VERSION,
      sha256: sha256(MAC_LIBRARY),
    },
    "search-tokenizer-linux-x64": {
      version: TOKENIZER_VERSION,
      sha256: sha256(LINUX_LIBRARY),
    },
  };
  const LIBRARIES = {
    ...ENGINE_FILE,
    "search-tokenizer-darwin-arm64.dylib": MAC_LIBRARY,
    "search-tokenizer-linux-x64.so": LINUX_LIBRARY,
  };
  const BUILT = {
    ...ENGINE_BUILT,
    "search-tokenizer-darwin-arm64": {
      run: "https://github.com/aidenlx/zotlit-repo/actions/runs/1",
      revision: "856043019",
    },
    "search-tokenizer-linux-x64": "local",
  } as const;
  const ONE_RUN = Object.fromEntries(
    [
      "search-tokenizer-darwin-arm64",
      "search-tokenizer-darwin-x64",
      "search-tokenizer-linux-arm64",
      "search-tokenizer-linux-x64",
      "search-tokenizer-win32-arm64",
      "search-tokenizer-win32-x64",
      "sqlite-engine",
    ].map((name) => [
      name,
      {
        run: "https://github.com/aidenlx/zotlit-repo/actions/runs/1",
        revision: "856043019",
      },
    ]),
  );

  it("packs the library of each desktop target that has one, with the Unicode licence and the source once, and no entry for a target without one", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer(LIBRARIES, BUILT);
    const pack = await buildResourcePack({
      pins: TOKENIZER_PINS,
      pandocWasm: pandoc.packageDir,
      searchTokenizer: tokenizer.packageDir,
    });

    for (const [name, bytes] of [
      ["search-tokenizer-darwin-arm64", MAC_LIBRARY],
      ["search-tokenizer-linux-x64", LINUX_LIBRARY],
    ] as const) {
      const read = await readPackEntry(bytesRange(pack), {
        name,
        ...TOKENIZER_PINS[name],
      });
      expect(read.ok && Array.from(read.bytes)).toEqual(Array.from(bytes));
      expect(versionInIndex(pack, name)).toBe(TOKENIZER_VERSION);
    }
    const windows = await readPackEntry(bytesRange(pack), {
      name: "search-tokenizer-win32-x64",
      version: TOKENIZER_VERSION,
      sha256: "0".repeat(64),
    });
    expect(windows.ok || windows.failure.kind).toBe("entry-missing");
    const text = new TextDecoder().decode(pack);
    expect(text.split("UNICODE LICENSE V3")).toHaveLength(2);
    expect(text).toContain(
      "https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer",
    );
  });

  it("refuses a pin for a desktop target with no library", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer(LIBRARIES, {
      ...ENGINE_BUILT,
      "search-tokenizer-darwin-arm64": "local",
    });
    await expect(
      buildResourcePack({
        pins: TOKENIZER_PINS,
        pandocWasm: pandoc.packageDir,
        searchTokenizer: tokenizer.packageDir,
      }),
    ).rejects.toThrow(
      '"search-tokenizer-linux-x64" has a pin, and libraries/provenance.json of the Search Tokenizer records no library for it',
    );
  });

  it("refuses a library without a pin", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer(LIBRARIES, BUILT);
    await expect(
      buildResourcePack({
        pins: PINS,
        pandocWasm: pandoc.packageDir,
        searchTokenizer: tokenizer.packageDir,
      }),
    ).rejects.toThrow(
      'package.json has no pin for "search-tokenizer-darwin-arm64"',
    );
  });

  it("names for a release each binary with no library or with a library that CI did not build", () => {
    expect(releaseGaps(BUILT)).toEqual([
      "search-tokenizer-darwin-x64: no library",
      "search-tokenizer-linux-arm64: no library",
      "search-tokenizer-linux-x64: built on a local machine, not by CI",
      "search-tokenizer-win32-arm64: no library",
      "search-tokenizer-win32-x64: no library",
      "sqlite-engine: built on a local machine, not by CI",
    ]);
  });

  it("asks a release for the six libraries and the SQLite engine of one run at one source revision", () => {
    expect(releaseGaps(ONE_RUN)).toEqual([]);
    expect(
      releaseGaps({
        ...ONE_RUN,
        "search-tokenizer-win32-x64": {
          run: "https://github.com/aidenlx/zotlit-repo/actions/runs/2",
          revision: "b0f94c8de",
        },
      }),
    ).toEqual([
      "the libraries come from 2 runs, not one: https://github.com/aidenlx/zotlit-repo/actions/runs/1 at 856043019, https://github.com/aidenlx/zotlit-repo/actions/runs/2 at b0f94c8de",
    ]);
  });

  const DIGEST = "a".repeat(64);
  const ONE_SOURCE = Object.fromEntries(
    Object.entries(ONE_RUN).map(([name, build]) => [
      name,
      { ...build, sourceDigest: DIGEST },
    ]),
  );

  it("asks a release for libraries built from the source digest of the tree being released, and names both digests when they differ", () => {
    expect(sourceDigestGaps(ONE_SOURCE, DIGEST)).toEqual([]);
    expect(sourceDigestGaps(ONE_SOURCE, "b".repeat(64))).toEqual([
      `the libraries were built from the source digest ${DIGEST}, and this tree has the source digest ${"b".repeat(64)}`,
    ]);
  });

  it("refuses libraries whose provenance records no source digest and says to take them again", () => {
    expect(sourceDigestGaps(ONE_RUN, DIGEST)).toEqual([
      "libraries/provenance.json records no source digest: take the artifact of a new run of the Search Tokenizer workflow again",
    ]);
  });

  describe("the SHA256SUMS of the run", () => {
    const RUN = "https://github.com/aidenlx/zotlit-repo/actions/runs/1";
    const FILES = {
      "search-tokenizer-darwin-arm64": "search-tokenizer-darwin-arm64.dylib",
      "search-tokenizer-darwin-x64": "search-tokenizer-darwin-x64.dylib",
      "search-tokenizer-linux-arm64": "search-tokenizer-linux-arm64.so",
      "search-tokenizer-linux-x64": "search-tokenizer-linux-x64.so",
      "search-tokenizer-win32-arm64": "search-tokenizer-win32-arm64.dll",
      "search-tokenizer-win32-x64": "search-tokenizer-win32-x64.dll",
      "sqlite-engine": "sqlite-engine.wasm",
    };
    const hashOf = (file: string) => sha256(new TextEncoder().encode(file));
    const SUMS = Object.values(FILES)
      .map((file) => `${hashOf(file)}  ${file}`)
      .join("\n");
    const RUN_PINS = Object.fromEntries(
      Object.entries(FILES).map(([name, file]) => [
        name,
        { version: "1.4", sha256: hashOf(file) },
      ]),
    );

    it("accepts pins equal to the SHA256SUMS of the run that built the libraries", () => {
      expect(
        artifactGaps(ONE_RUN, RUN_PINS, {
          directory: "art",
          run: RUN,
          sums: SUMS,
        }),
      ).toEqual([]);
    });

    it("names each pin that differs from the SHA256SUMS of the run", () => {
      expect(
        artifactGaps(
          ONE_RUN,
          {
            ...RUN_PINS,
            "search-tokenizer-win32-x64": {
              version: "1.4",
              sha256: "0".repeat(64),
            },
          },
          {
            directory: "art",
            run: RUN,
            sums: SUMS.split("\n")
              .filter((line) => !line.endsWith("sqlite-engine.wasm"))
              .join("\n"),
          },
        ),
      ).toEqual([
        `search-tokenizer-win32-x64: the pin is ${"0".repeat(64)}, and SHA256SUMS of art gives ${hashOf(FILES["search-tokenizer-win32-x64"])}`,
        `sqlite-engine: the pin is ${hashOf(FILES["sqlite-engine"])}, and SHA256SUMS of art gives none`,
      ]);
    });

    it("joins the gaps of the build, of the source digest and of the artifact in the release check", () => {
      expect(
        releaseCheckGaps({
          provenance: { ...ONE_RUN, "sqlite-engine": "local" },
          pins: RUN_PINS,
          sourceDigest: DIGEST,
          artifact: { directory: "art", run: RUN, sums: undefined },
        }),
      ).toEqual([
        "sqlite-engine: built on a local machine, not by CI",
        "libraries/provenance.json records no source digest: take the artifact of a new run of the Search Tokenizer workflow again",
        "art has no SHA256SUMS",
      ]);
      expect(
        releaseCheckGaps({
          provenance: ONE_SOURCE,
          pins: RUN_PINS,
          sourceDigest: DIGEST,
        }),
      ).toEqual([]);
    });

    it("refuses the artifact of another run and an artifact without SHA256SUMS", () => {
      expect(
        artifactGaps(ONE_RUN, RUN_PINS, {
          directory: "art",
          run: "https://github.com/aidenlx/zotlit-repo/actions/runs/2",
          sums: SUMS,
        }),
      ).toEqual([
        `art is the artifact of https://github.com/aidenlx/zotlit-repo/actions/runs/2, and the libraries come from ${RUN}`,
      ]);
      expect(
        artifactGaps(ONE_RUN, RUN_PINS, {
          directory: "art",
          run: RUN,
          sums: undefined,
        }),
      ).toEqual(["art has no SHA256SUMS"]);
    });
  });
});
