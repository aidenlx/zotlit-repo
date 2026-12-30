import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import type { BuildPlaces } from "./libraries.ts";
import { BINARIES, copiesDirectory, LIBRARY_TARGETS } from "./libraries.ts";
import { REPOSITORY_ROOT } from "./source-digest.ts";
import type { StoreAnswer, TokenizerStore } from "./tokenizer-build.ts";
import {
  getTokenizerBuild,
  placeLocalBuild,
  STORED_FILES,
} from "./tokenizer-build.ts";

const ONE = "1".repeat(64);
const TWO = "2".repeat(64);
const encode = (value: string) => new TextEncoder().encode(value);
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function tar(files: Readonly<Record<string, Uint8Array>>): Uint8Array {
  const folder = mkdtempSync(join(root, "asset-"));
  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), bytes);
  }
  return execFileSync("tar", ["-czf", "-", ...Object.keys(files)], {
    cwd: folder,
  });
}

const binariesOf = (digest: string) =>
  Object.fromEntries(
    BINARIES.map(({ file }) => [file, encode(`${file} of ${digest}`)]),
  );

function assetFiles(
  digest: string,
  change: (files: Record<string, Uint8Array>) => void = () => {},
): Record<string, Uint8Array> {
  const binaries = binariesOf(digest);
  const files: Record<string, Uint8Array> = {
    ...binaries,
    SHA256SUMS: encode(
      Object.entries(binaries)
        .map(([file, bytes]) => `${sha256(bytes)}  ${file}\n`)
        .join(""),
    ),
    SOURCE_DIGEST: encode(`${digest}\n`),
    RUN: encode("https://github.com/aidenlx/zotlit-repo/actions/runs/1\n"),
    REVISION: encode(`${"a".repeat(40)}\n`),
  };
  change(files);
  return files;
}

const asset = (...args: Parameters<typeof assetFiles>): Uint8Array =>
  tar(assetFiles(...args));

function artifact(...args: Parameters<typeof assetFiles>): string {
  const folder = mkdtempSync(join(root, "artifact-"));
  for (const [name, bytes] of Object.entries(assetFiles(...args)))
    writeFileSync(join(folder, name), bytes);
  return folder;
}

class FakeStore implements TokenizerStore {
  readonly asked: string[] = [];
  readonly assets = new Map<string, Uint8Array>();
  reachable = true;
  url = (digest: string) => `https://store.invalid/${digest}.tar.gz`;
  get = async (digest: string): Promise<StoreAnswer> => {
    this.asked.push(digest);
    if (!this.reachable)
      return { kind: "unreachable", detail: "getaddrinfo ENOTFOUND" };
    const archive = this.assets.get(digest);
    return archive === undefined
      ? { kind: "absent" }
      : { kind: "found", archive };
  };
}

let root: string;
let places: BuildPlaces;
let store: FakeStore;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zotlit-tokenizer-build-"));
  places = {
    folder: join(root, "worktree", "libraries"),
    copies: join(root, "cache", "tokenizer-builds"),
  };
  store = new FakeStore();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const folderFile = (file: string) =>
  readFileSync(join(places.folder, file), "utf8");
const [HOST] = LIBRARY_TARGETS;

describe("the Tokenizer Build of a tree", () => {
  it("comes from the store, checked, into the folder, and a copy stays outside the worktree", async () => {
    store.assets.set(ONE, asset(ONE));
    const result = await getTokenizerBuild(ONE, store, places);
    expect(result).toMatchObject({
      ok: true,
      from: "store",
      build: { digest: ONE, local: false },
    });
    for (const { file } of BINARIES)
      expect(folderFile(file)).toBe(`${file} of ${ONE}`);
    expect(readdirSync(places.copies)).toEqual([ONE]);
  });

  it("comes from the folder or the local copy with no network when the digest was got before", async () => {
    store.assets.set(ONE, asset(ONE));
    await getTokenizerBuild(ONE, store, places);
    store.reachable = false;
    expect(await getTokenizerBuild(ONE, store, places)).toMatchObject({
      ok: true,
      from: "folder",
    });
    const second = { ...places, folder: join(root, "second", "libraries") };
    expect(await getTokenizerBuild(ONE, store, second)).toMatchObject({
      ok: true,
      from: "copy",
      build: { digest: ONE },
    });
    expect(store.asked).toEqual([ONE]);
  });

  it("is absent when the store lacks the digest, with a message that names the digest and the next command", async () => {
    const result = await getTokenizerBuild(ONE, store, places);
    expect(result).toMatchObject({
      ok: false,
      reason: { kind: "absent", digest: ONE },
    });
    expect(result.ok || result.message).toContain(ONE);
    expect(result.ok || result.message).toContain("Push the branch");
    expect(result.ok || result.message).toContain("tokenizer-build.ts local");
    expect(existsSync(places.folder)).toBe(false);
  });

  it("fails with no network and no local copy, and names the store's error", async () => {
    store.reachable = false;
    const result = await getTokenizerBuild(ONE, store, places);
    expect(result).toMatchObject({
      ok: false,
      reason: { kind: "offline", digest: ONE },
    });
    expect(result.ok || result.message).toContain("getaddrinfo ENOTFOUND");
    expect(result.ok || result.message).toContain(places.copies);
  });

  it("refuses a stored build whose bytes differ from its SHA256SUMS, and keeps no copy of it", async () => {
    const { file } = BINARIES[0]!;
    store.assets.set(
      ONE,
      asset(ONE, (files) => {
        files[file] = encode("other bytes");
      }),
    );
    const result = await getTokenizerBuild(ONE, store, places);
    expect(result).toMatchObject({
      ok: false,
      reason: { kind: "damaged", digest: ONE },
    });
    expect(result.ok || result.message).toContain(
      `${file} hashes to ${sha256(encode("other bytes"))}`,
    );
    expect(existsSync(places.folder)).toBe(false);
    expect(readdirSync(places.copies)).toEqual([]);
  });

  it("refuses a stored build that holds a file outside the list of a stored build", async () => {
    for (const extra of ["LOCAL", "sub/sqlite-engine.wasm"]) {
      store.assets.set(
        ONE,
        asset(ONE, (files) => {
          files[extra] = encode("more");
        }),
      );
      const result = await getTokenizerBuild(ONE, store, places);
      expect(result).toMatchObject({
        ok: false,
        reason: { kind: "damaged", digest: ONE },
      });
      expect(result.ok || result.message).toContain(
        `it holds ${extra.split("/")[0]}`,
      );
      expect(existsSync(places.folder)).toBe(false);
      expect(readdirSync(places.copies)).toEqual([]);
    }
  });

  it("comes from the artifact folder of the run when the store lacks the digest, checked, and not marked local", async () => {
    const result = await getTokenizerBuild(ONE, store, {
      ...places,
      artifact: artifact(ONE),
    });
    expect(result).toMatchObject({
      ok: true,
      from: "artifact",
      build: { digest: ONE, local: false },
    });
    for (const { file } of BINARIES)
      expect(folderFile(file)).toBe(`${file} of ${ONE}`);
    expect(existsSync(join(places.folder, "LOCAL"))).toBe(false);
  });

  it("takes the store's build when the store holds the digest, and leaves the artifact folder unread", async () => {
    store.assets.set(ONE, asset(ONE));
    expect(
      await getTokenizerBuild(ONE, store, {
        ...places,
        artifact: join(root, "no-artifact"),
      }),
    ).toMatchObject({ ok: true, from: "store" });
  });

  it("refuses an artifact folder of another digest, with bytes that differ from its SHA256SUMS, or with a file outside the list of a stored build", async () => {
    const { file } = BINARIES[0]!;
    const cases = [
      [artifact(TWO), `it was built from the source digest ${TWO}`],
      [
        artifact(ONE, (files) => {
          files[file] = encode("other bytes");
        }),
        `${file} hashes to ${sha256(encode("other bytes"))}`,
      ],
      [
        artifact(ONE, (files) => {
          files.LOCAL = encode("built on this computer");
        }),
        "it holds LOCAL",
      ],
    ] as const;
    for (const [folder, detail] of cases) {
      const result = await getTokenizerBuild(ONE, store, {
        ...places,
        artifact: folder,
      });
      expect(result).toMatchObject({
        ok: false,
        reason: { kind: "artifact", digest: ONE, folder },
      });
      expect(result.ok || result.message).toContain(detail);
      expect(result.ok || result.message).toContain(
        "ZOTLIT_TOKENIZER_ARTIFACT",
      );
      expect(existsSync(places.folder)).toBe(false);
    }
  });

  it("refuses a stored build of another source digest", async () => {
    store.assets.set(ONE, asset(TWO));
    expect(await getTokenizerBuild(ONE, store, places)).toMatchObject({
      ok: false,
      reason: {
        kind: "damaged",
        detail: `it was built from the source digest ${TWO}`,
      },
    });
  });

  it("accepts a local build for a digest that the store lacks, marks it local, and gives way to the store's build", async () => {
    const library = join(root, "search-tokenizer.dylib");
    writeFileSync(library, "built here");
    const addon = join(root, "native.node");
    writeFileSync(addon, "addon built here");
    const placed = await placeLocalBuild(ONE, [library, addon], {
      store,
      places,
      target: HOST,
    });
    expect(placed).toMatchObject({
      ok: true,
      build: {
        digest: ONE,
        local: true,
        sha256: {
          [HOST!.file]: sha256(encode("built here")),
          "native-darwin-arm64.node": sha256(encode("addon built here")),
        },
      },
    });
    expect(folderFile(HOST!.file)).toBe("built here");
    expect(folderFile("native-darwin-arm64.node")).toBe("addon built here");
    expect(await getTokenizerBuild(ONE, store, places)).toMatchObject({
      ok: true,
      from: "folder",
      build: { local: true },
    });
    store.reachable = false;
    const second = { ...places, folder: join(root, "second", "libraries") };
    expect(await getTokenizerBuild(ONE, store, second)).toMatchObject({
      ok: true,
      from: "copy",
      build: { local: true },
    });
    store.reachable = true;
    store.assets.set(ONE, asset(ONE));
    expect(await getTokenizerBuild(ONE, store, places)).toMatchObject({
      ok: true,
      from: "store",
      build: { local: false },
    });
    expect(existsSync(join(places.folder, "LOCAL"))).toBe(false);
  });

  it("refuses a local build for a digest that the store holds", async () => {
    store.assets.set(ONE, asset(ONE));
    const library = join(root, "search-tokenizer.dylib");
    writeFileSync(library, "built here");
    const placed = await placeLocalBuild(ONE, [library], {
      store,
      places,
      target: HOST,
    });
    expect(placed).toMatchObject({ ok: false });
    expect(placed.ok || placed.message).toContain(ONE);
    expect(existsSync(places.folder)).toBe(false);
  });

  it("gives each digest its own build, and a switch back to a digest that was got before needs no network", async () => {
    store.assets.set(ONE, asset(ONE));
    store.assets.set(TWO, asset(TWO));
    await getTokenizerBuild(ONE, store, places);
    expect(await getTokenizerBuild(TWO, store, places)).toMatchObject({
      ok: true,
      build: { digest: TWO },
    });
    expect(folderFile("sqlite-engine.wasm")).toBe(
      `sqlite-engine.wasm of ${TWO}`,
    );
    store.reachable = false;
    expect(await getTokenizerBuild(ONE, store, places)).toMatchObject({
      ok: true,
      from: "copy",
      build: { digest: ONE },
    });
    expect(folderFile("sqlite-engine.wasm")).toBe(
      `sqlite-engine.wasm of ${ONE}`,
    );
  });

  it("empties the folder when the tree's digest has no build, so no test reads the binaries of another tree", async () => {
    store.assets.set(ONE, asset(ONE));
    await getTokenizerBuild(ONE, store, places);
    expect(await getTokenizerBuild(TWO, store, places)).toMatchObject({
      ok: false,
    });
    expect(existsSync(places.folder)).toBe(false);
  });
});

describe("the folder of the local copies", () => {
  it("is in the cache folder of the user, and an empty XDG_CACHE_HOME or LOCALAPPDATA counts as unset", () => {
    const home = join(root, "home");
    expect(
      copiesDirectory({ env: { XDG_CACHE_HOME: "" }, home, platform: "linux" }),
    ).toBe(join(home, ".cache", "zotlit", "tokenizer-builds"));
    expect(
      copiesDirectory({ env: { LOCALAPPDATA: "" }, home, platform: "win32" }),
    ).toBe(join(home, "AppData", "Local", "zotlit", "tokenizer-builds"));
    expect(
      copiesDirectory({
        env: { XDG_CACHE_HOME: join(root, "cache") },
        home,
        platform: "linux",
      }),
    ).toBe(join(root, "cache", "zotlit", "tokenizer-builds"));
  });
});

const BINARIES_LINE = regex("^\\s*binaries=\\((.*)\\)$", "mu");
const FILES_LINE = regex("^\\s*files=\\((.*)\\)$", "mu");

describe("the store workflow", () => {
  it("checks the artifact against the binaries and the files of a stored build", () => {
    const workflow = readFileSync(
      join(REPOSITORY_ROOT, ".github", "workflows", "tokenizer-store.yml"),
      "utf8",
    );
    const binaries = BINARIES_LINE.exec(workflow)?.[1]?.split(" ") ?? [];
    const files =
      FILES_LINE.exec(workflow)?.[1]
        ?.split(" ")
        .flatMap((name) => (name === '"${binaries[@]}"' ? binaries : [name])) ??
      [];
    expect(binaries.toSorted()).toEqual(
      BINARIES.map(({ file }) => file).toSorted(),
    );
    expect(files.toSorted()).toEqual(STORED_FILES.toSorted());
  });
});
