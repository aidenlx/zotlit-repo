import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  mkdtempDisposable,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import pandoc from "@zotlit/pandoc/provenance.json" with { type: "json" };
import { PACK_INDEX_BYTES, parseIndex } from "@zotlit/resource-pack/format.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";
import manifest from "@zotlit/resources/package.json" with { type: "json" };
import { writeContainer } from "@zotlit/scripts/shell/pack-build";
import type { TreeBuild } from "@zotlit/search-tokenizer/libraries.ts";
import { sqliteEngine, treeBuild } from "@zotlit/search-tokenizer/libraries.ts";
import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";
import { treeDigest } from "@zotlit/search-tokenizer/source-digest.ts";

import { citeprocEntry } from "./citeproc.ts";
import type { ResourcePackOptions } from "./pack.ts";
import { resourcePackContents } from "./pack.ts";
import { webpEntry } from "./webp.ts";

const PACK_VERSION = "1.0.0-beta.3";
const SQLITE_BINARY = new TextEncoder().encode("\0asm pretend sqlite");

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const MAC_ADDON = new TextEncoder().encode("\xcf\xfa\xed\xfe pretend addon");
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
  await writeFile(join(packageDir, "NOTICE"), UNICODE_NOTICE);
  await copyFile(
    fileURLToPath(
      new URL(
        "toolchain.json",
        import.meta.resolve("@zotlit/search-tokenizer/package.json"),
      ),
    ),
    join(packageDir, "toolchain.json"),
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
const CITATION_MODULE = new TextEncoder().encode("\0asm pretend citeproc");
const CITATION_LICENCES = {
  "NOTICE.md": "The source code is at https://example.invalid/pandoc\n",
  "COPYING.md": "GNU GENERAL PUBLIC LICENSE, Version 2\n",
  COPYRIGHT: "Copyright (C) 2006-2026 John MacFarlane\n",
  "THIRD-PARTY-LICENSES.txt": "/* a licence in a comment */\n",
  "licenses/gmp/COPYINGv2": "The licence of the GMP library\n",
};
const citeproc = await mkdtemp(join(tmpdir(), "zotlit-citeproc-"));
afterAll(() => rm(citeproc, { recursive: true, force: true }));
for (const [file, content] of Object.entries({
  "module.wasm": CITATION_MODULE,
  "provenance.json": JSON.stringify(pandoc),
  ...CITATION_LICENCES,
})) {
  await mkdir(dirname(join(citeproc, file)), { recursive: true });
  await writeFile(join(citeproc, file), content);
}

const MANIFEST_PINS = {
  ...manifest.packEntries,
  citeproc: { version: pandoc.tag, sha256: sha256(CITATION_MODULE) },
};

const PINS = {
  ...MANIFEST_PINS,
  "sqlite-engine": { version: PACK_VERSION, sha256: sha256(SQLITE_BINARY) },
};

const buildResourcePack = async (
  options: Omit<ResourcePackOptions, "zotlit" | "citeproc"> &
    Partial<Pick<ResourcePackOptions, "zotlit">>,
) =>
  writeContainer(
    await resourcePackContents({ zotlit: [], citeproc, ...options }),
  );

const readPinned = (pack: Uint8Array, name: keyof typeof PINS) =>
  readPackEntry(bytesRange(pack), { name, ...PINS[name] });

const versionInIndex = (pack: Uint8Array, name: string) =>
  parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!.entries.find(
    (entry) => entry.name === name,
  )!.upstreamVersion;

describe("buildResourcePack", () => {
  it("ships the pinned lossless WebP WASM and the codec licence", async () => {
    await using tokenizer = await installedTokenizer();
    const pack = await buildResourcePack({
      pins: PINS,
      pdfOutline,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });
    const wasm = await readPinned(pack, "webp-encoder-wasm");
    if (!wasm.ok) throw new Error("Missing WebP encoder");
    expect(WebAssembly.validate(wasm.bytes)).toBe(true);
    await expect(
      webpEntry({
        ...PINS,
        "webp-encoder-wasm": { ...PINS["webp-encoder-wasm"], version: "other" },
      }),
    ).rejects.toThrow('the pin of "webp-encoder-wasm" is other');
    expect(new TextDecoder().decode(pack)).toContain(
      "Copyright (c) 2010, Google Inc.",
    );
  });

  it("packs the SQLite engine of the Search Tokenizer package, with the public domain statement, the Unicode licence and the source", async () => {
    await using tokenizer = await installedTokenizer();
    const pack = await buildResourcePack({
      pins: PINS,
      pdfOutline,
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
    await using tokenizer = await installedTokenizer();
    const pack = await buildResourcePack({
      pins: PINS,
      pdfOutline,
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

  it("packs the citation module with the notices and licences of its package, and refuses a package of another version than its pin", async () => {
    await using tokenizer = await installedTokenizer();
    const build = (version: string) =>
      buildResourcePack({
        pins: { ...PINS, citeproc: { ...PINS.citeproc, version } },
        pdfOutline,
        searchTokenizer: tokenizer.packageDir,
        tree: tokenizer.tree(),
      });
    const pack = await build(pandoc.tag);

    const read = await readPinned(pack, "citeproc");
    expect(read.ok && Array.from(read.bytes)).toEqual(
      Array.from(CITATION_MODULE),
    );
    const text = new TextDecoder().decode(pack);
    expect(text).toContain(CITATION_LICENCES["NOTICE.md"].trim());
    expect(text).toContain(CITATION_LICENCES["COPYING.md"].trim());
    expect(text).toContain(CITATION_LICENCES.COPYRIGHT.trim());
    expect(text).toContain("/* a licence in a comment * /");
    expect(text).toContain(
      "licenses/gmp/COPYINGv2:\n\nThe licence of the GMP library",
    );
    await expect(build("other")).rejects.toThrow(
      `The installed @zotlit/citeproc is ${pandoc.tag}, and the pin of "citeproc" is other`,
    );
  });

  it("refuses a citation module built from a different commit than Pandoc", async () => {
    await using folder = await mkdtempDisposable(
      join(tmpdir(), "zotlit-citeproc-"),
    );
    await cp(citeproc, folder.path, { recursive: true });
    await writeFile(
      join(folder.path, "provenance.json"),
      JSON.stringify({ tag: pandoc.tag, commit: "other" }),
    );
    await expect(citeprocEntry(PINS, folder.path)).rejects.toThrow(
      `@zotlit/citeproc uses other and @zotlit/pandoc uses ${pandoc.commit}`,
    );
  });

  it("packs the worker scripts of ZotLit as the ZotLit build pins them: those that mobile reads at start first, the desktop ones last", async () => {
    await using tokenizer = await installedTokenizer();
    const script = (name: string) => {
      const bytes = new TextEncoder().encode(`(() => {/* ${name} */})();\n`);
      return { name, bytes, sha256: sha256(bytes), upstreamVersion: "2.3.0" };
    };
    const zotlit = [
      "attachment-store-worker",
      "citation-parse-worker",
      "pdf-outline-worker",
      "webp-encoder-worker",
      "zotero-reads-web-worker",
      "zotero-reads-worker",
    ].map(script);
    const pack = await buildResourcePack({
      zotlit,
      pins: PINS,
      pdfOutline,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });

    const names = parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!.entries.map(
      ({ name }) => name,
    );
    expect(names.slice(0, 5)).toEqual([
      "citation-parse-worker",
      "zotero-reads-web-worker",
      "attachment-store-worker",
      "webp-encoder-worker",
      "webp-encoder-wasm",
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

  it("refuses outline model bytes that differ from the pin", async () => {
    await using tokenizer = await installedTokenizer();
    const stale = "0".repeat(64);
    await expect(
      buildResourcePack({
        pins: {
          ...PINS,
          "pdf-outline-net": { ...PINS["pdf-outline-net"], sha256: stale },
        },
        pdfOutline,
        searchTokenizer: tokenizer.packageDir,
        tree: tokenizer.tree(),
      }),
    ).rejects.toThrow(
      `The bytes of "pdf-outline-net" hash to ${MANIFEST_PINS["pdf-outline-net"].sha256}, and its pin is ${stale}`,
    );
  });

  it("compresses an entry at least as small as the writer's own gzip does", async () => {
    const binary = new Uint8Array(await readFile(sqliteEngine()));
    await using tokenizer = await installedTokenizer({
      "sqlite-engine.wasm": binary,
    });
    const pins = {
      ...PINS,
      "sqlite-engine": { version: PACK_VERSION, sha256: sha256(binary) },
    };
    const lengthOf = (pack: Uint8Array) =>
      parseIndex(pack.subarray(0, PACK_INDEX_BYTES))!.entries.find(
        ({ name }) => name === "sqlite-engine",
      )!.length;

    const built = await buildResourcePack({
      pins,
      pdfOutline,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });
    const plain = await writePack({
      entries: [
        {
          name: "sqlite-engine",
          bytes: binary,
          sha256: sha256(binary),
          upstreamVersion: PACK_VERSION,
        },
      ],
    });

    expect(lengthOf(built)).toBeLessThan(lengthOf(plain));
    const read = await readPackEntry(bytesRange(built), {
      name: "sqlite-engine",
      ...pins["sqlite-engine"],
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
    packEntries: MANIFEST_PINS,
  };
  const pinsOf = (tokenizer: { readonly tree: () => TreeBuild }) =>
    packPins(MANIFEST, { tree: tokenizer.tree(), tokenizerVersion: 3 });

  it("pins the outline model from the manifest and each binary of the Tokenizer Build at the version of the pack", async () => {
    await using tokenizer = await installedTokenizer(LIBRARIES);
    expect(pinsOf(tokenizer)).toEqual({
      ...MANIFEST_PINS,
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
    await using tokenizer = await installedTokenizer(LIBRARIES);
    const pins = pinsOf(tokenizer);
    const pack = await buildResourcePack({
      pins,
      pdfOutline,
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

  it("packs the Native Addon of the Tokenizer Build with no tokenizer version, and with its licence", async () => {
    await using tokenizer = await installedTokenizer({
      ...LIBRARIES,
      "native-darwin-arm64.node": MAC_ADDON,
    });
    const pins = pinsOf(tokenizer);
    const pin = { version: PACK_VERSION, sha256: sha256(MAC_ADDON) };
    expect(pins["native-darwin-arm64"]).toEqual(pin);
    const pack = await buildResourcePack({
      pins,
      pdfOutline,
      searchTokenizer: tokenizer.packageDir,
      tree: tokenizer.tree(),
    });

    const read = await readPackEntry(bytesRange(pack), {
      name: "native-darwin-arm64",
      ...pin,
    });
    expect(read.ok && Array.from(read.bytes)).toEqual(Array.from(MAC_ADDON));
    const text = new TextDecoder().decode(pack);
    expect(text).toContain("native-darwin-arm64: the Native Addon of ZotLit");
  });

  it("packs a local build of the Search Tokenizer", async () => {
    await using tokenizer = await installedTokenizer(LIBRARIES, {
      local: true,
    });
    await expect(
      buildResourcePack({
        pins: pinsOf(tokenizer),
        pdfOutline,
        searchTokenizer: tokenizer.packageDir,
        tree: tokenizer.tree(),
      }),
    ).resolves.toBeInstanceOf(Uint8Array);
  });

  it("refuses a pin for a desktop target that the Tokenizer Build has no library for", async () => {
    await using tokenizer = await installedTokenizer(LIBRARIES);
    await using other = await installedTokenizer({
      ...ENGINE_FILE,
      "search-tokenizer-darwin-arm64.dylib": MAC_LIBRARY,
    });
    await expect(
      buildResourcePack({
        pins: pinsOf(tokenizer),
        pdfOutline,
        searchTokenizer: other.packageDir,
        tree: other.tree(),
      }),
    ).rejects.toThrow(
      '"search-tokenizer-linux-x64" has a pin, and the Tokenizer Build in libraries/ of the Search Tokenizer has no search-tokenizer-linux-x64.so',
    );
  });

  it("refuses a library without a pin", async () => {
    await using tokenizer = await installedTokenizer(LIBRARIES);
    await expect(
      buildResourcePack({
        pins: PINS,
        pdfOutline,
        searchTokenizer: tokenizer.packageDir,
        tree: tokenizer.tree(),
      }),
    ).rejects.toThrow(
      'The pins of the pack have no pin for "search-tokenizer-darwin-arm64"',
    );
  });
});
