import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { PACK_INDEX_BYTES, parseIndex } from "@zotlit/resource-pack/format.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";
import manifest from "@zotlit/resources/package.json" with { type: "json" };
import type { TreeBuild } from "@zotlit/search-tokenizer/libraries.ts";
import { sqliteEngine, treeBuild } from "@zotlit/search-tokenizer/libraries.ts";
import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";
import { treeDigest } from "@zotlit/search-tokenizer/source-digest.ts";

import { buildResourcePack } from "./pack.ts";

const PANDOC_VERSION = "3.10";
const PANDOC_BINARY = new TextEncoder().encode("\0asm pretend pandoc");
const PANDOC_LICENSE =
  "Pandoc is released under the [GPL], version 2 or later:\n\nCopyright (C) 2006-2024 John MacFarlane\n";

const PACK_VERSION = "1.0.0-beta.3";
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

const MAC_LIBRARY = new TextEncoder().encode("\xcf\xfa\xed\xfe pretend dylib");
const LINUX_LIBRARY = new TextEncoder().encode("\x7fELF pretend so");
const UNICODE_NOTICE =
  "UNICODE LICENSE V3\n\nCopyright © 2020-2024 Unicode, Inc.\n";

const ENGINE_FILE = { "sqlite-engine.wasm": SQLITE_BINARY };

async function installedTokenizer(
  libraries: Readonly<Record<string, Uint8Array>> = ENGINE_FILE,
  { local = false }: { readonly local?: boolean } = {},
) {
  const packageDir = await mkdtemp(join(tmpdir(), "zotlit-search-tokenizer-"));
  const folder = join(packageDir, "libraries");
  await mkdir(folder, { recursive: true });
  await mkdir(join(packageDir, "sqlite"), { recursive: true });
  await writeFile(join(packageDir, "NOTICE"), UNICODE_NOTICE);
  await writeFile(
    join(packageDir, "sqlite", "provenance.json"),
    JSON.stringify({ version: "3.54.1" }),
  );
  for (const [file, bytes] of Object.entries(libraries))
    await writeFile(join(folder, file), bytes);
  await writeFile(
    join(folder, "SHA256SUMS"),
    Object.entries(libraries)
      .map(([file, bytes]) => `${sha256(bytes)}  ${file}\n`)
      .join(""),
  );
  await writeFile(join(folder, "SOURCE_DIGEST"), `${treeDigest()}\n`);
  if (local) await writeFile(join(folder, "LOCAL"), "built on this computer\n");
  return {
    packageDir,
    tree: () =>
      treeBuild({ directory: folder, copies: join(packageDir, "copies") }),
    [Symbol.asyncDispose]: () =>
      rm(packageDir, { recursive: true, force: true }),
  };
}

const pdfOutline = fileURLToPath(
  new URL(".", import.meta.resolve("@zotlit/pdf-outline/package.json")),
);
const pdfReader = fileURLToPath(
  new URL(".", import.meta.resolve("@zotlit/pdf-reader/package.json")),
);
const pdfjs = fileURLToPath(
  new URL(".", import.meta.resolve("@zotlit/pdfjs/package.json")),
);
const { "pandoc-engine": _, ...MANIFEST_PINS } = manifest.packEntries;

const PINS = {
  ...MANIFEST_PINS,
  "pandoc-engine": { version: PANDOC_VERSION, sha256: sha256(PANDOC_BINARY) },
  "sqlite-engine": { version: PACK_VERSION, sha256: sha256(SQLITE_BINARY) },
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
      zotlit: [],
      pins: PINS,
      pandocWasm: pandoc.packageDir,
      pdfOutline,
      pdfReader,
      pdfjs,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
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
        zotlit: [],
        pins: {
          ...PINS,
          "pandoc-engine": { version: PANDOC_VERSION, sha256: "0".repeat(64) },
        },
        pandocWasm: pandoc.packageDir,
        pdfOutline,
        pdfReader,
        pdfjs,
        searchTokenizer: tokenizer.packageDir,
        tree: tokenizer.tree(),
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
        zotlit: [],
        pins: PINS,
        pandocWasm: pandoc.packageDir,
        pdfOutline,
        pdfReader,
        pdfjs,
        searchTokenizer: tokenizer.packageDir,
        tree: tokenizer.tree(),
      }),
    ).rejects.toThrow(
      'The installed pandoc-wasm holds Pandoc 3.11, and the pin of "pandoc-engine" is 3.10',
    );
  });

  it("packs the SQLite engine of the Search Tokenizer package, with the public domain statement, the Unicode licence and the source", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer();
    const pack = await buildResourcePack({
      zotlit: [],
      pins: PINS,
      pandocWasm: pandoc.packageDir,
      pdfOutline,
      pdfReader,
      pdfjs,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });

    const read = await readPinned(pack, "sqlite-engine");
    expect(read.ok && Array.from(read.bytes)).toEqual(
      Array.from(SQLITE_BINARY),
    );
    expect(versionInIndex(pack, "sqlite-engine")).toBe(PACK_VERSION);
    const text = new TextDecoder().decode(pack);
    expect(text).toContain("sqlite-engine: SQLite 3.54.1,");
    expect(text).toContain("dedicated to the public domain");
    expect(text).toContain("UNICODE LICENSE V3");
    expect(text).toContain(
      "https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer",
    );
  });

  it("packs the files of the outline model that the manifest pins, and names them in the notice", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer();
    const pack = await buildResourcePack({
      zotlit: [],
      pins: PINS,
      pandocWasm: pandoc.packageDir,
      pdfOutline,
      pdfReader,
      pdfjs,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });

    for (const [name, pin] of Object.entries(MANIFEST_PINS)) {
      const read = await readPackEntry(bytesRange(pack), { name, ...pin });
      expect(read.ok && sha256(read.bytes)).toBe(pin.sha256);
    }
    expect(new TextDecoder().decode(pack)).toContain(
      "pdf-outline-runtime, pdf-outline-net, pdf-outline-tree: the model",
    );
  });

  it("packs the PDF.js entries of ZotLit Reader first, as their pins, with each licence", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer();
    const pack = await buildResourcePack({
      zotlit: [],
      pins: PINS,
      pandocWasm: pandoc.packageDir,
      pdfOutline,
      pdfReader,
      pdfjs,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });

    const index = parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!;
    expect(index.entries.slice(0, 2).map(({ name }) => name)).toEqual([
      "pdfjs-worker",
      "pdfjs-data",
    ]);
    for (const name of ["pdfjs-worker", "pdfjs-data"] as const)
      expect((await readPinned(pack, name)).ok).toBe(true);
    const text = new TextDecoder().decode(pack);
    for (const licence of [
      "Apache License",
      "Foxit standard fonts:",
      "LIBERATION FONT SOFTWARE",
      "OpenJPEG:",
      "JBIG2 decoder (PDFium):",
      "Adobe CMaps:",
    ])
      expect(text).toContain(licence);
  });

  it("packs the worker scripts of ZotLit as the ZotLit build pins them: those that mobile reads at start first, the desktop ones last", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer();
    const script = (name: string) => {
      const bytes = new TextEncoder().encode(`(() => {/* ${name} */})();\n`);
      return { name, bytes, sha256: sha256(bytes), upstreamVersion: "2.3.0" };
    };
    const zotlit = [
      "attachment-store-worker",
      "citation-parse-worker",
      "pdf-outline-worker",
      "zotero-reads-web-worker",
      "zotero-reads-worker",
    ].map(script);
    const pack = await buildResourcePack({
      zotlit,
      pins: PINS,
      pandocWasm: pandoc.packageDir,
      pdfOutline,
      pdfReader,
      pdfjs,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });

    const names = parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!.entries.map(
      ({ name }) => name,
    );
    expect(names.slice(0, 4)).toEqual([
      "citation-parse-worker",
      "zotero-reads-web-worker",
      "attachment-store-worker",
      "pdfjs-worker",
    ]);
    expect(names.slice(-2)).toEqual([
      "pdf-outline-worker",
      "zotero-reads-worker",
    ]);
    for (const { name, bytes, sha256: pin, upstreamVersion } of zotlit) {
      const read = await readPackEntry(bytesRange(pack), {
        name,
        version: upstreamVersion,
        sha256: pin,
      });
      expect(read.ok && new TextDecoder().decode(read.bytes)).toBe(
        new TextDecoder().decode(bytes),
      );
    }
  });

  it("compresses an entry at least as small as the writer's own gzip does", async () => {
    const binary = new Uint8Array(await readFile(sqliteEngine()));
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
      zotlit: [],
      pins,
      pandocWasm: pandoc.packageDir,
      pdfOutline,
      pdfReader,
      pdfjs,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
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
  const LIBRARIES = {
    ...ENGINE_FILE,
    "search-tokenizer-darwin-arm64.dylib": MAC_LIBRARY,
    "search-tokenizer-linux-x64.so": LINUX_LIBRARY,
  };
  const MANIFEST = {
    version: PACK_VERSION,
    packEntries: { ...MANIFEST_PINS, "pandoc-engine": PINS["pandoc-engine"] },
  };
  const pinsOf = (tokenizer: { readonly tree: () => TreeBuild }) =>
    packPins(MANIFEST, { tree: tokenizer.tree(), tokenizerVersion: 3 });

  it("pins the Pandoc Engine from the manifest and each binary of the Tokenizer Build at the version of the pack", async () => {
    await using tokenizer = await installedTokenizer(LIBRARIES);
    expect(pinsOf(tokenizer)).toEqual({
      ...MANIFEST_PINS,
      "pandoc-engine": PINS["pandoc-engine"],
      "search-tokenizer-darwin-arm64": {
        version: PACK_VERSION,
        sha256: sha256(MAC_LIBRARY),
        tokenizerVersion: 3,
      },
      "search-tokenizer-linux-x64": {
        version: PACK_VERSION,
        sha256: sha256(LINUX_LIBRARY),
        tokenizerVersion: 3,
      },
      "sqlite-engine": {
        version: PACK_VERSION,
        sha256: sha256(SQLITE_BINARY),
        tokenizerVersion: 3,
      },
    });
    await rm(join(tokenizer.packageDir, "libraries"), { recursive: true });
    expect(packPins(MANIFEST, { tree: tokenizer.tree() })).toEqual(
      MANIFEST.packEntries,
    );
  });

  it("packs the library of each desktop target in the Tokenizer Build at the version of the pack, with the Unicode licence and the source once, and no entry for a target without one", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer(LIBRARIES);
    const pins = pinsOf(tokenizer);
    const pack = await buildResourcePack({
      zotlit: [],
      pins,
      pandocWasm: pandoc.packageDir,
      pdfOutline,
      pdfReader,
      pdfjs,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });

    for (const [name, bytes] of [
      ["search-tokenizer-darwin-arm64", MAC_LIBRARY],
      ["search-tokenizer-linux-x64", LINUX_LIBRARY],
    ] as const) {
      const read = await readPackEntry(bytesRange(pack), {
        name,
        ...pins[name]!,
      });
      expect(read.ok && Array.from(read.bytes)).toEqual(Array.from(bytes));
      expect(versionInIndex(pack, name)).toBe(PACK_VERSION);
    }
    const windows = await readPackEntry(bytesRange(pack), {
      name: "search-tokenizer-win32-x64",
      version: PACK_VERSION,
      sha256: "0".repeat(64),
    });
    expect(windows.ok || windows.failure.kind).toBe("entry-missing");
    const text = new TextDecoder().decode(pack);
    expect(text.split("UNICODE LICENSE V3")).toHaveLength(2);
    expect(text).toContain(
      "https://github.com/aidenlx/zotlit-repo/tree/main/packages/search-tokenizer",
    );
  });

  it("packs a local build of the Search Tokenizer", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer(LIBRARIES, {
      local: true,
    });
    await expect(
      buildResourcePack({
        zotlit: [],
        pins: pinsOf(tokenizer),
        pandocWasm: pandoc.packageDir,
        pdfOutline,
        pdfReader,
        pdfjs,
        searchTokenizer: tokenizer.packageDir,
        tree: tokenizer.tree(),
      }),
    ).resolves.toBeInstanceOf(Uint8Array);
  });

  it("refuses a pin for a desktop target that the Tokenizer Build has no library for", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer(LIBRARIES);
    await using other = await installedTokenizer({
      ...ENGINE_FILE,
      "search-tokenizer-darwin-arm64.dylib": MAC_LIBRARY,
    });
    await expect(
      buildResourcePack({
        zotlit: [],
        pins: pinsOf(tokenizer),
        pandocWasm: pandoc.packageDir,
        pdfOutline,
        pdfReader,
        pdfjs,
        searchTokenizer: other.packageDir,
        tree: other.tree(),
      }),
    ).rejects.toThrow(
      '"search-tokenizer-linux-x64" has a pin, and the Tokenizer Build in libraries/ of the Search Tokenizer has no search-tokenizer-linux-x64.so',
    );
  });

  it("refuses a library without a pin", async () => {
    await using pandoc = await installedPandoc();
    await using tokenizer = await installedTokenizer(LIBRARIES);
    await expect(
      buildResourcePack({
        zotlit: [],
        pins: PINS,
        pandocWasm: pandoc.packageDir,
        pdfOutline,
        pdfReader,
        pdfjs,
        searchTokenizer: tokenizer.packageDir,
        tree: tokenizer.tree(),
      }),
    ).rejects.toThrow(
      'The pins of the pack have no pin for "search-tokenizer-darwin-arm64"',
    );
  });
});
